import AVFoundation
import MediaPlayer
import NaturalLanguage
import Observation
import SkyreaderKit
import UIKit

/// A text read aloud, on with the screen locked, with its controls there and in Control Center.
@MainActor @Observable
final class Listening {
  static let speeds = [0.8, 1, 1.2, 1.5, 1.75, 2]
  private static let skipSeconds = 15.0
  private static let speedKey = "listening.speed"

  private(set) var isPlaying = false
  var speed: Double {
    didSet {
      UserDefaults.standard.set(speed, forKey: Self.speedKey)
      speaker?.speed = speed
      tell()
    }
  }
  /// The cover, for the lock screen.
  var picture: Data? { didSet { tell() } }
  @ObservationIgnored var onMove: (Place) -> Void = { _ in }
  @ObservationIgnored var onPause: () -> Void = {}
  @ObservationIgnored var onEnd: () -> Void = {}

  private var position: Int
  /// Characters a second, at the voice's own speed. A guess until it has said enough.
  private var pace = 15.0
  @ObservationIgnored private var made = (characters: 0, seconds: 0.0)
  @ObservationIgnored private let narration: Narration
  @ObservationIgnored private let title: String
  @ObservationIgnored private let byline: String?
  @ObservationIgnored private let voice: AVSpeechSynthesisVoice
  @ObservationIgnored private var speaker: Speaker?
  @ObservationIgnored private var toldAt = ContinuousClock.now
  @ObservationIgnored private var wasInterrupted = false
  @ObservationIgnored private var commands: [(MPRemoteCommand, Any)] = []
  @ObservationIgnored private var observers: [any NSObjectProtocol] = []

  init(
    to narration: Narration, from position: Int, in voice: AVSpeechSynthesisVoice, title: String,
    byline: String?
  ) {
    self.narration = narration
    self.position = position
    self.title = title
    self.byline = byline
    let saved = UserDefaults.standard.double(forKey: Self.speedKey)
    speed = Self.speeds.contains(saved) ? saved : 1
    self.voice = voice
    takeCommands()
    observe()
  }

  /// At the speed it's read.
  var secondsLeft: Double { seconds(narration.length - position) / speed }

  private func seconds(_ characters: Int) -> Double { Double(characters) / pace }

  // MARK: What the reader does

  func play() {
    guard !isPlaying else { return }
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio)
      try session.setActive(true)
    } catch {
      // Something else has the sound, such as a call.
      return
    }
    wasInterrupted = false
    isPlaying = true
    speak()
  }

  func pause() {
    guard isPlaying else { return }
    isPlaying = false
    speaker?.stop()
    speaker = nil
    tell()
    onPause()
  }

  func skip(forward: Bool) {
    let characters = Int(Self.skipSeconds * pace * speed)
    go(to: narration.skip(from: position, by: forward ? characters : -characters))
  }

  /// For good.
  func stop() {
    isPlaying = false
    speaker?.stop()
    speaker = nil
    for (command, target) in commands { command.removeTarget(target) }
    commands = []
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    // What was playing before may go on.
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func go(to position: Int) {
    move(to: position)
    guard position < narration.length else { return onEnd() }
    if isPlaying { speak() } else { tell() }
  }

  private func move(to position: Int) {
    self.position = position
    onMove(narration.place(at: position))
  }

  /// Always afresh from where it is, whatever stopped it.
  private func speak() {
    speaker?.stop()
    let speaker = Speaker(narration, from: position, voice: voice, speed: speed, pace: pace)
    speaker.onMove = { [weak self] in
      guard let self else { return }
      move(to: $0)
      // The lock screen counts on by itself, a little off.
      if ContinuousClock.now - toldAt > .seconds(10) { tell() }
    }
    speaker.onMake = { [weak self] characters, seconds in
      guard let self else { return }
      made = (made.characters + characters, made.seconds + seconds)
      // A heading alone says little about the rest.
      guard made.seconds > 10 else { return }
      pace = Double(made.characters) / made.seconds
    }
    speaker.onEnd = { [weak self] in self?.onEnd() }
    speaker.onFail = { [weak self] in self?.pause() }
    self.speaker = speaker
    speaker.start()
    tell()
  }

  // MARK: The lock screen

  private func tell() {
    guard !commands.isEmpty else { return }
    toldAt = .now
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: title,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
      MPMediaItemPropertyPlaybackDuration: seconds(narration.length),
      MPNowPlayingInfoPropertyElapsedPlaybackTime: seconds(position),
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
      MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? speed : 0,
    ]
    if let byline { info[MPMediaItemPropertyArtist] = byline }
    if let image = picture.flatMap(UIImage.init) {
      // Asked for on any thread.
      info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) {
        @Sendable _ in image
      }
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  private func takeCommands() {
    let center = MPRemoteCommandCenter.shared()
    let interval = [NSNumber(value: Self.skipSeconds)]
    center.skipForwardCommand.preferredIntervals = interval
    center.skipBackwardCommand.preferredIntervals = interval
    take(center.playCommand) { listening, _ in listening.play() }
    take(center.pauseCommand) { listening, _ in listening.pause() }
    take(center.togglePlayPauseCommand) { listening, _ in
      if listening.isPlaying { listening.pause() } else { listening.play() }
    }
    take(center.skipForwardCommand) { listening, _ in listening.skip(forward: true) }
    take(center.skipBackwardCommand) { listening, _ in listening.skip(forward: false) }
    take(center.changePlaybackPositionCommand) { listening, time in
      guard let time else { return }
      let characters = Int(time * listening.pace) - listening.position
      listening.go(to: listening.narration.skip(from: listening.position, by: characters))
    }
  }

  /// `act` is given the time asked for, if the command has one.
  private func take(
    _ command: MPRemoteCommand, _ act: @escaping @MainActor (Listening, Double?) -> Void
  ) {
    // Called on any thread.
    let target = command.addTarget { @Sendable [weak self] event in
      let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
      Task { @MainActor [weak self] in
        if let self, !commands.isEmpty { act(self, time) }
      }
      return .success
    }
    commands.append((command, target))
  }

  // MARK: What else happens

  private func observe() {
    observe(AVAudioSession.interruptionNotification) { listening, info in
      switch info[AVAudioSessionInterruptionTypeKey]
        .flatMap(AVAudioSession.InterruptionType.init)
      {
      case .began:
        let wasPlaying = listening.isPlaying
        listening.pause()
        listening.wasInterrupted = wasPlaying
      case .ended:
        let options = AVAudioSession.InterruptionOptions(
          rawValue: info[AVAudioSessionInterruptionOptionKey] ?? 0)
        if listening.wasInterrupted, options.contains(.shouldResume) { listening.play() }
      default: break
      }
    }
    // Headphones taken off mustn't leave it reading to the room.
    observe(AVAudioSession.routeChangeNotification) { listening, info in
      let reason = info[AVAudioSessionRouteChangeReasonKey]
        .flatMap(AVAudioSession.RouteChangeReason.init)
      if reason == .oldDeviceUnavailable { listening.pause() }
    }
    // Other headphones, say, stop the sound. If they were taken off, that's told as well.
    observe(.AVAudioEngineConfigurationChange) { listening, _ in
      Task {
        try? await Task.sleep(for: .seconds(0.3))
        if listening.isPlaying, listening.speaker?.isStalled == true { listening.speak() }
      }
    }
  }

  private func observe(
    _ name: Notification.Name, _ act: @escaping @MainActor (Listening, [String: UInt]) -> Void
  ) {
    observers.append(
      // On no queue: the engine would wait for it, and stopping the engine waits for that.
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) {
        @Sendable [weak self] notification in
        var info: [String: UInt] = [:]
        for case (let key as String, let value as UInt) in notification.userInfo ?? [:] {
          info[key] = value
        }
        Task { @MainActor [weak self, info] in
          if let self, !observers.isEmpty { act(self, info) }
        }
      })
  }
}

extension AVSpeechSynthesisVoice {
  /// The best on the phone for a text's language, which is the reader's own kind of it if they
  /// speak it. Better ones can be downloaded in Settings. Nil when none speaks it.
  static func best(for text: String) -> AVSpeechSynthesisVoice? {
    let own = currentLanguageCode()
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    var code = own
    if let found = recognizer.dominantLanguage?.rawValue {
      let language = Locale.Language(identifier: found)
      if language.languageCode != Locale.Language(identifier: own).languageCode {
        // Where most of its speakers are: `zh-Hans` is `zh-CN`.
        let full = Locale.Language(identifier: language.maximalIdentifier)
        code = [full.languageCode?.identifier, full.region?.identifier]
          .compactMap { $0 }.joined(separator: "-")
      }
    }
    let voices = speechVoices()
    let better = voices.filter { $0.language == code && $0.quality != .default }
    if let best = better.max(by: { $0.quality.rawValue < $1.quality.rawValue })
      ?? AVSpeechSynthesisVoice(language: code)
    {
      return best
    }
    // Not of that country: Arabic's is `ar-001`.
    let language = Locale.Language(identifier: code).languageCode
    return voices.first { Locale.Language(identifier: $0.language).languageCode == language }
  }
}

// MARK: - The voice

/// Speaks from one place on, once. The speech is made a little ahead and played as the app's
/// own sound, not by the synthesizer: that goes on with the screen locked, and at exactly the
/// speed asked for.
@MainActor
private final class Speaker {
  var onMove: (Int) -> Void = { _ in }
  /// How much was made of how many characters, in seconds.
  var onMake: (Int, Double) -> Void = { _, _ in }
  var onEnd: () -> Void = {}
  var onFail: () -> Void = {}
  var speed: Double { didSet { pitch.rate = Float(speed) } }
  /// Something outside the app stopped the sound.
  var isStalled: Bool { hasSound && !engine.isRunning }

  private static let secondsAhead = 30.0
  private let narration: Narration
  private let voice: AVSpeechSynthesisVoice
  private let pace: Double
  private let synthesizer = AVSpeechSynthesizer()
  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private let pitch = AVAudioUnitTimePitch()
  private var next: Narration.Piece?
  private var isMaking = false
  private var hasSound = false
  private var isStopped = false
  /// Made and not yet heard.
  private var waiting = 0.0
  /// How long the pieces that are made in full are, by where they start.
  private var lengths: [Int: Double] = [:]
  private var position: Int

  init(
    _ narration: Narration, from position: Int, voice: AVSpeechSynthesisVoice, speed: Double,
    pace: Double
  ) {
    self.narration = narration
    self.voice = voice
    self.speed = speed
    self.pace = pace
    self.position = position
    next = narration.piece(at: position)
    pitch.rate = Float(speed)
    engine.attach(player)
    engine.attach(pitch)
  }

  func start() { makeMore() }

  func stop() {
    guard !isStopped else { return }
    isStopped = true
    synthesizer.stopSpeaking(at: .immediate)
    player.stop()
    engine.stop()
  }

  private func makeMore() {
    guard !isStopped, !isMaking else { return }
    guard let piece = next else {
      if waiting < 0.01 {
        stop()
        // One that never made a sound can't have read it.
        if hasSound { onEnd() } else { onFail() }
      }
      return
    }
    guard waiting < Self.secondsAhead else { return }
    isMaking = true
    next = narration.piece(at: piece.end)
    let utterance = AVSpeechUtterance(string: piece.text)
    utterance.voice = voice
    let gathering = Gathering { [weak self] sound in
      Task { @MainActor [weak self] in self?.take(sound, of: piece) }
    }
    synthesizer.write(utterance) { @Sendable in gathering.add($0) }
  }

  private func take(_ sound: Sound, of piece: Narration.Piece) {
    guard !isStopped else { return }
    if sound.isLast {
      isMaking = false
      lengths[piece.start] = sound.end
      onMake(piece.text.utf16.count, sound.end)
    }
    if !sound.samples.isEmpty {
      guard play(sound, of: piece) else {
        stop()
        return onFail()
      }
    }
    makeMore()
  }

  private func play(_ sound: Sound, of piece: Narration.Piece) -> Bool {
    guard
      let format = AVAudioFormat(standardFormatWithSampleRate: sound.rate, channels: 1),
      let buffer = AVAudioPCMBuffer(
        pcmFormat: format, frameCapacity: AVAudioFrameCount(sound.samples.count)),
      let channel = buffer.floatChannelData?[0]
    else { return false }
    for (i, sample) in sound.samples.enumerated() { channel[i] = sample }
    buffer.frameLength = buffer.frameCapacity
    if !hasSound {
      engine.connect(player, to: pitch, format: format)
      engine.connect(pitch, to: engine.mainMixerNode, format: format)
      do { try engine.start() } catch { return false }
      hasSound = true
      player.play()
    }
    let seconds = Double(sound.samples.count) / sound.rate
    waiting += seconds
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) {
      @Sendable [weak self] _ in
      Task { @MainActor [weak self] in self?.played(seconds, of: piece, until: sound.end) }
    }
    return true
  }

  private func played(_ seconds: Double, of piece: Narration.Piece, until time: Double) {
    guard !isStopped else { return }
    waiting -= seconds
    let characters = Double(piece.text.utf16.count)
    // It's nearly always made in full long before it's heard.
    let length = lengths[piece.start] ?? max(time + 1, characters / pace)
    let end = piece.start + Int(characters * min(1, time / length))
    if end > position {
      position = end
      onMove(end)
    }
    makeMore()
  }
}

/// Part of a piece, as made.
private struct Sound: Sendable {
  let samples: [Float]
  let rate: Double
  /// How far into the piece it goes, in seconds.
  let end: Double
  let isLast: Bool
}

/// The synthesizer hands over crumbs of sound. These are half a second each.
private final class Gathering: @unchecked Sendable {
  // It's called by one thread at a time.
  private let give: @Sendable (Sound) -> Void
  private var samples: [Float] = []
  private var rate = 1.0
  private var count = 0
  private var isDone = false

  init(_ give: @escaping @Sendable (Sound) -> Void) { self.give = give }

  func add(_ buffer: AVAudioBuffer) {
    guard !isDone, let buffer = buffer as? AVAudioPCMBuffer else { return }
    let length = Int(buffer.frameLength)
    // An empty one says that's all.
    guard length > 0 else {
      isDone = true
      return pass(isLast: true)
    }
    rate = buffer.format.sampleRate
    count += length
    let step = buffer.stride
    if let channel = buffer.floatChannelData?[0] {
      for i in 0..<length { samples.append(channel[i * step]) }
    } else if let channel = buffer.int16ChannelData?[0] {
      for i in 0..<length { samples.append(Float(channel[i * step]) / 32768) }
    } else if let channel = buffer.int32ChannelData?[0] {
      for i in 0..<length { samples.append(Float(channel[i * step]) / 2_147_483_648) }
    }
    if Double(samples.count) >= rate / 2 { pass(isLast: false) }
  }

  private func pass(isLast: Bool) {
    give(Sound(samples: samples, rate: rate, end: Double(count) / rate, isLast: isLast))
    samples = []
  }
}
