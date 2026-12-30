import AVFoundation
import Observation
import SkyreaderKit
import SwiftUI
import UIKit
import WebKit

struct PagePicture {
  let image: UIImage
  let settings: ReaderSettings
  let isDark: Bool
}

/// A highlight to open a text at, and where on the screen it's to be.
struct Look {
  let id: String
  let y: Double
}

/// One save open in the reader page: sends it commands, and hands what it reports to the
/// library. Or a post from the Feeds page, of which nothing is kept but that it was opened.
@MainActor @Observable
final class ReaderController: NSObject {
  enum Text { case loading, ready, none, unreachable }

  let rkey: String
  private(set) var text = Text.loading
  var settings: ReaderSettings {
    didSet {
      guard settings != oldValue else { return }
      settings.save()
      sendSettings()
    }
  }
  /// How much of the top of the page is under the clock and the camera, once it's laid out.
  var top: Double? {
    didSet {
      if oldValue == nil { open() } else if top != oldValue { sendSettings() }
    }
  }
  /// A video from the text, playing above it.
  private(set) var video: VideoPlayer?
  /// The room it takes.
  var videoHeight = 0.0 {
    didSet { if video != nil, videoHeight != oldValue { sendSettings() } }
  }
  /// A picture from the text, over the whole screen.
  var enlarged: EnlargedPicture?

  /// How far through, whenever the page comes to rest.
  private(set) var fraction = 0.0
  /// The same for the line that shows it, which keeps up with the finger.
  private(set) var progress = 0.0
  private(set) var isAtEnd = false
  /// Where the highlights are, from 0 to 1 down the whole text, as last asked for.
  private(set) var marks: [Double] = []
  private(set) var headingCount = 0
  private(set) var page: Int?
  private(set) var pages: Int?
  private(set) var isSelecting = false
  /// The page has drawn the text. Starting it can take a moment.
  private(set) var isDrawn = false
  private(set) var tappedID: String?
  /// Where the tapped highlight is on the page, while it's still.
  private(set) var highlightBox: ReaderBox?
  /// What a highlight just made can become.
  private(set) var nextSize: SelectionUnit?
  /// A tap on the text asks for what's around it, and another puts it away. So does
  /// scrolling back up a little, and on down.
  private(set) var showsControls = false
  /// What to do with the save. With the rest, and at the end of the text.
  private(set) var showsActions = false
  /// Where the reading before this one stopped, until the reader moves.
  private(set) var earlierPlace: Place?
  /// The highlight whose note is being written.
  var editing: ReaderHighlight?
  var isSelectionTooLong = false
  /// It was to be read aloud, and can't be.
  var whyNotRead: String?
  /// A footnote is in a card over the text.
  private(set) var isFootnoteShown = false
  /// A link in the text, tapped.
  var tappedLink: TappedLink?
  /// A page on the web, over the text.
  var webPage: WebPage?
  /// A PDF's own pages, over the text.
  private(set) var isShowingOriginal = false

  /// How the page looked when it was last left or stepped back from, for its card on the Desk.
  private(set) var picture: PagePicture?
  /// It takes the place of its own card, which stays until the text is there.
  private(set) var isCovered: Bool
  /// How the page looked before, to show until then.
  let cover: PagePicture?
  /// Opened at a highlight. Until the reader goes on from it, that isn't reading: their place
  /// stays where it was.
  private(set) var look: Look?
  /// Where on the page that highlight came to be.
  private(set) var landedAt: Double?
  /// Only here to have its picture taken.
  private let isSitting: Bool
  let post: OpenedPost?
  /// Nil for one with no page on the web.
  let discussion: Discussion?
  /// Something was highlighted that can't be until it's saved.
  var isAskingToSave = false

  /// The text being read aloud, or paused.
  private(set) var listening: Listening?

  /// The page folded down to its highlights or its headings.
  @ObservationIgnored private(set) lazy var folded = FoldedText { [weak self] in self?.send($0) }

  /// What the reader is writing to be public.
  var composer: PublicComposer?

  @ObservationIgnored private(set) lazy var webView = makeWebView()
  @ObservationIgnored private let library: LibraryModel
  @ObservationIgnored private var scrolling: NSKeyValueObservation?
  @ObservationIgnored private var turns = ScrollTurns()
  @ObservationIgnored private var scrolledAt = ContinuousClock.now
  @ObservationIgnored private var html = ""
  @ObservationIgnored private var isPageReady = false
  @ObservationIgnored private var place: Place?
  /// The place the page opened at: being there isn't reading.
  @ObservationIgnored private var openedAt: Place?
  @ObservationIgnored private var hasMoved = false
  /// Where the reader was when they went to a highlight or a heading.
  @ObservationIgnored private var cameFrom: Place?
  /// Where it was before the reader moved it, and how far through that is, which both change by
  /// themselves when a picture above arrives.
  @ObservationIgnored private var lookedFrom: (place: Place, fraction: Double)?
  @ObservationIgnored private let lookedAt = Date()
  /// A finger has moved the page. VoiceOver moves it without one.
  @ObservationIgnored private var isMovedByHand = UIAccessibility.isVoiceOverRunning
  /// Those the page has been given. A sync can bring more.
  @ObservationIgnored private var drawn: Set<String> = []
  @ObservationIgnored private var keeping: Task<Void, Never>?
  /// It's to be read aloud as soon as the page has said what there is to say.
  @ObservationIgnored private var isToListen = false
  /// The voice was stopped before the end, so that's where it goes on from.
  @ObservationIgnored private var isHalfHeard = false
  /// Where the page is to go once the app is back on the screen: until then it's stopped,
  /// while the voice goes on.
  @ObservationIgnored private var behind: ReaderCommand?

  init(
    rkey: String, library: LibraryModel, cover: PagePicture? = nil, look: Look? = nil,
    isSitting: Bool = false
  ) {
    self.rkey = rkey
    self.library = library
    self.cover = cover
    self.look = look
    self.isSitting = isSitting
    post = nil
    discussion = library.library.saves[rkey].flatMap { library.discussion(of: $0) }
    isCovered = cover != nil
    settings = .saved
    // Until the page says, and for good when there's no text.
    progress = library.library.saves[rkey]?.fractionRead ?? 0
  }

  init(_ post: OpenedPost) {
    // Its pictures go with the next sync, as those of a save that's gone do.
    rkey = "post"
    library = post.feeds.library
    self.post = post
    discussion = library.discussion(of: post.post, from: post.site)
    cover = nil
    isSitting = false
    isCovered = false
    settings = .saved
  }

  var save: Save? { post == nil ? library.library.saves[rkey] : nil }

  /// Reading them takes a while, when there are many.
  var highlightCount: Int { save?.highlights.count ?? 0 }

  var highlights: [ReaderHighlight] {
    (save?.highlights ?? []).compactMap(ReaderHighlight.init)
  }

  var tappedHighlight: ReaderHighlight? {
    tappedID.flatMap { id in highlights.first { $0.id == id } }
  }

  /// The place in the text is shared first: later, it would count as read after the pages.
  func showOriginal() {
    rest()
    isShowingOriginal = true
  }

  func hideOriginal() { isShowingOriginal = false }

  // MARK: Opening

  /// Again after `unreachable`, too.
  func load() async {
    guard text != .ready else { return }
    if let post {
      text = .loading
      switch await post.feeds.text(of: post.post, in: post.site) {
      case .html(let html):
        self.html = html
        text = .ready
        open()
      case .none: text = .none
      case .unreachable: text = .unreachable
      }
      return
    }
    guard let save else { return }
    text = .loading
    switch await library.text(of: save) {
    case .html(let html):
      self.html = html
      place = library.place(in: rkey)
      if look != nil {
        cameFrom = place
      } else if library.isNewReading(rkey) {
        if isSitting { place = nil } else { readAgain() }
      }
      text = .ready
      open()
    case .none: text = .none
    case .unreachable: text = .unreachable
    }
  }

  /// Read again after a long time: from the top, as on the web.
  private func readAgain() {
    let openedAt = Date()
    if let place, place.paragraph > 0 {
      earlierPlace = place
      self.place = nil
    }
    // Another device may have been in it since the phone last heard.
    Task { [library, rkey, weak self] in
      await library.sync()
      if library.beginReading(rkey, at: openedAt) { return }
      guard let self, earlierPlace != nil else { return }
      earlierPlace = library.place(in: rkey)
      goToEarlierPlace()
    }
  }

  /// Draws it again as the library has it, after a change was refused.
  func redraw() { open() }

  private func open() {
    guard isPageReady, text == .ready, let top = textTop else { return }
    openedAt = nil
    lookedFrom = nil
    letGo()
    drawn = highlightIDs
    let pictures = "\(PictureHandler.scheme)://save/\(rkey)"
    let article: ReaderArticle
    if let post {
      article = ReaderArticle(
        html: html, url: post.post.url ?? "", pictures: pictures, title: post.post.title,
        byline: post.byline, highlights: [], place: place)
    } else if let save {
      article = ReaderArticle(
        html: html, url: save.kind == .book ? "" : save.url, pictures: pictures,
        title: save.displayTitle, byline: save.byline, highlights: highlights, place: place)
    } else {
      return
    }
    send(.open(article, settings: settings, top: top))
  }

  /// The page has nothing tapped or being chosen any more.
  private func letGo() {
    isSelecting = false
    tappedID = nil
    highlightBox = nil
    nextSize = nil
    isFootnoteShown = false
  }

  /// Under the clock, and under the video.
  private var textTop: Double? { top.map { $0 + (video == nil ? 0 : videoHeight) } }

  private func sendSettings() {
    if let top = textTop { send(.settings(settings, top: top)) }
  }

  func goToEarlierPlace() {
    guard let earlierPlace else { return }
    place = earlierPlace
    self.earlierPlace = nil
    hasMoved = true
    open()
  }

  /// The reader is leaving the text, or the app.
  func rest() {
    // Listening, the place is the voice's and not the page's.
    rest(isAtEnd: !isHeard && fraction >= 1)
  }

  private func rest(isAtEnd: Bool) {
    keeping?.cancel()
    keeping = nil
    guard hasMoved, let place else { return }
    library.share(place, isAtEnd: isAtEnd, in: rkey)
    // Said once: by the time they're back, they may have read on elsewhere.
    openedAt = place
    hasMoved = false
  }

  private func makeWebView() -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    // The page has its own way of choosing a passage, without handles or a menu.
    configuration.preferences.isTextInteractionEnabled = false
    configuration.userContentController.add(MessageRelay(to: self), name: "reader")
    configuration.setURLSchemeHandler(
      PictureHandler(rkey: rkey, library: library), forURLScheme: PictureHandler.scheme)
    let webView = WKWebView(frame: .zero, configuration: configuration)
    webView.navigationDelegate = self
    webView.allowsLinkPreview = false
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    scrolling = webView.scrollView.observe(\.contentOffset) { [weak self] view, _ in
      MainActor.assumeIsolated { self?.scrolled(view) }
    }
    #if DEBUG
      webView.isInspectable = true
    #endif
    webView.loadHTMLString(Self.readerPage, baseURL: nil)
    return webView
  }

  /// mobile/reader, as `npm run build` made it.
  private static let readerPage: String = {
    guard
      let url = Bundle.main.url(
        forResource: "reader", withExtension: "html", subdirectory: "reader"),
      let html = try? String(contentsOf: url, encoding: .utf8)
    else { fatalError("reader/reader.html is missing: run `npm run build` in mobile/") }
    return html
  }()

  func send(_ command: ReaderCommand) {
    guard let json = try? JSONEncoder().encode(command) else { return }
    webView.callAsyncJavaScript(
      "skyreaderReceive(JSON.parse(command))",
      arguments: ["command": String(decoding: json, as: UTF8.self)],
      in: nil, in: .page)
  }

  // MARK: Scrolling

  /// How much there is to scroll through. None in pages, or when it all fits.
  private var room: Double {
    guard settings.layout == .scroll else { return 0 }
    return webView.scrollView.contentSize.height - webView.scrollView.bounds.height
  }

  /// The part of the whole text that's on the screen.
  var shownPart: ClosedRange<Double>? {
    if let page, let pages {
      return Double(page - 1) / Double(pages)...Double(page) / Double(pages)
    }
    let view = webView.scrollView
    let whole = view.contentSize.height
    guard whole > 0 else { return nil }
    let start = min(max(view.contentOffset.y / whole, 0), 1)
    return start...min(1, start + view.bounds.height / whole)
  }

  /// Whether pulling up on the text has nothing else to do. Pages don't go that way. Scrolling
  /// text does until its end, and flicks that get there can come a few in a row.
  var isDoneScrolling: Bool {
    // A long footnote scrolls too.
    if isFootnoteShown { return false }
    return settings.layout == .pages
      || (isScrolledOut && ContinuousClock.now - scrolledAt > .seconds(0.6))
  }

  /// As it is now: nothing says so when the text grows, for larger type or a picture.
  private var isScrolledOut: Bool { webView.scrollView.contentOffset.y >= room - 1 }

  private func scrolled(_ view: UIScrollView) {
    scrolledAt = .now
    guard isDrawn else { return }
    let room = room
    guard room > 1 else { return }
    let y = settle(in: room)
    guard view.isDragging || view.isDecelerating, !isSelecting, tappedID == nil else {
      return turns.rest(at: y)
    }
    guard let way = turns.move(to: y), way == .up || !isAtEnd else { return }
    let shows = way == .up
    if showsControls != shows { showsControls = shows }
    if showsActions != shows { showsActions = shows }
  }

  /// Takes in where the scrolling is, and answers it, without the bounce past either end.
  @discardableResult private func settle(in room: Double) -> Double {
    let y = min(max(Double(webView.scrollView.contentOffset.y), 0), room)
    progress = y / room
    let isAtEnd = y >= room - 1
    if isAtEnd != self.isAtEnd {
      self.isAtEnd = isAtEnd
      // They stay through the first of the way back up, which would bring them again.
      if isAtEnd { showsActions = true }
    }
    return y
  }

  func putControlsAway() {
    showsControls = false
    showsActions = false
  }

  // MARK: Pictures and video

  private func enlarge(
    _ address: String, whole: String?, alt: String, _ box: ReaderBox
  ) async {
    let configuration = WKSnapshotConfiguration()
    // As much of it as is on the screen.
    configuration.rect = box.rect.intersection(webView.bounds)
    guard !configuration.rect.isEmpty, enlarged == nil else { return }
    let drawn = await withCheckedContinuation {
      (answer: CheckedContinuation<UIImage?, Never>) in
      webView.takeSnapshot(with: configuration) { image, _ in answer.resume(returning: image) }
    }
    guard let drawn, enlarged == nil else { return }
    let picture = EnlargedPicture(
      drawn, alt: alt, from: webView.convert(configuration.rect, to: nil))
    show(picture)
    guard let url = URL(string: address) else { return }
    if url.scheme == "data" {
      if let data = try? Data(contentsOf: url) { await picture.sharpen(with: data) }
    } else if let source = PictureSource(url),
      let own = await library.picture(source, in: rkey)
    {
      await picture.sharpen(with: own.data)
    }
    if let file = whole.flatMap({ URL(string: $0) }), PictureSource(url) != .web(file),
      let larger = await library.picture(.web(file), in: rkey)
    {
      await picture.sharpen(with: larger.data)
    }
  }

  func closePicture() { show(nil) }

  /// It comes and goes by a movement of its own.
  private func show(_ picture: EnlargedPicture?) {
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) { enlarged = picture }
  }

  private func play(_ id: String, from start: Int) {
    stopListening()
    putControlsAway()
    if let video, video.id == id { return video.play(from: start) }
    video = VideoPlayer(id: id, start: start) { [weak self] seconds in
      self?.send(.videoAt(id: seconds == nil ? nil : id, seconds: seconds ?? 0))
    } onGone: { [weak self] in
      self?.closeVideo()
    }
    sendSettings()
  }

  func closeVideo() {
    guard video != nil else { return }
    video = nil
    send(.videoAt(id: nil, seconds: 0))
    sendSettings()
  }

  // MARK: Highlights

  func setNote(_ note: String, on id: String) {
    guard var highlight = highlights.first(where: { $0.id == id }),
      highlight.note ?? "" != note
    else { return }
    highlight.note = note.isEmpty ? nil : note
    library.perform(
      .highlight(save: rkey, id: id, highlight.json, fields: ["note"]))
    send(.setNote(id: id, note: note))
  }

  func deselect() { if tappedID != nil { send(.deselect) } }

  func remove(_ id: String) {
    library.perform(.highlight(save: rkey, id: id, nil, fields: nil))
    if tappedID == id { tappedID = nil }
    drawn.remove(id)
    send(.removeHighlight(id: id))
  }

  // MARK: Listening

  /// From where the reader is, or again from the top once it's been read.
  func listen() {
    showsControls = true
    showsActions = true
    guard listening == nil, isDrawn, save != nil else { return }
    // One voice at a time.
    closeVideo()
    isToListen = true
    send(.speech)
  }

  func stopListening() {
    isToListen = false
    guard let listening else { return }
    // A pause has said where it was, and the reader may have read on since.
    if isHeard { rest(isAtEnd: false) }
    listening.stop()
    self.listening = nil
    isHalfHeard = true
  }

  private var isHeard: Bool { listening?.isPlaying == true }

  private func listen(to narration: Narration) {
    guard isToListen, listening == nil, let save else { return }
    isToListen = false
    guard narration.length > 0 else {
      whyNotRead = "There are no words in it."
      return
    }
    guard let voice = AVSpeechSynthesisVoice.best(for: narration.sample) else {
      whyNotRead = "This phone has no voice for its language."
      return
    }
    if look != nil {
      look = nil
      library.beginReading(rkey, at: lookedAt)
    }
    let isFinished = !isHalfHeard && fraction >= 1 && save.fractionRead == 1
    let start = isFinished ? 0 : place.map(narration.position) ?? 0
    let listening = Listening(
      to: narration, from: start < narration.length ? start : 0, in: voice,
      title: save.displayTitle, byline: save.byline)
    listening.onMove = { [weak self] in self?.heard(to: $0) }
    listening.onPause = { [weak self] in self?.rest(isAtEnd: false) }
    listening.onEnd = { [weak self] in self?.heardAll() }
    self.listening = listening
    listening.play()
    Task { [library] in listening.picture = await library.cover(of: save)?.data }
  }

  private func heard(to place: Place, atEnd: Bool = false) {
    self.place = place
    hasMoved = true
    earlierPlace = nil
    cameFrom = nil
    keepSoon()
    let follow = ReaderCommand.follow(place, atEnd: atEnd)
    if UIApplication.shared.applicationState == .background {
      behind = follow
    } else {
      behind = nil
      send(follow)
    }
  }

  private func heardAll() {
    guard let place else { return }
    heard(to: place, atEnd: true)
    library.share(place, isAtEnd: true, in: rkey)
    hasMoved = false
    listening?.stop()
    listening = nil
    isHalfHeard = false
  }

  /// The app is on the screen again.
  func comeBack() {
    guard let behind else { return }
    self.behind = nil
    send(behind)
  }

  // MARK: On the Desk

  /// In the place of another, which had its controls shown or not.
  func takeOver(showsControls: Bool, isCovered: Bool = true) {
    settings = .saved
    self.isCovered = isCovered && !isDrawn
    if isDrawn { catchUp() }
    self.showsControls = showsControls
    showsActions = showsControls
  }

  func takePicture() {
    guard isDrawn else { return }
    Task { if let picture = await makePicture() { self.picture = picture } }
  }

  func makePicture() async -> PagePicture? {
    // Without the video there would be a hole in it.
    guard isDrawn, video == nil else { return nil }
    let settings = settings
    let isDark = webView.traitCollection.userInterfaceStyle == .dark
    let image = await withCheckedContinuation { (answer: CheckedContinuation<UIImage?, Never>) in
      webView.takeSnapshot(with: nil) { image, _ in answer.resume(returning: image) }
    }
    return image.map { PagePicture(image: $0, settings: settings, isDark: isDark) }
  }

  // MARK: Folded down

  func fold(to kind: FoldedText.Kind) {
    deselect()
    folded.open(kind)
    catchUp()
  }

  private var highlightIDs: Set<String> {
    Set((save?.highlights ?? []).compactMap { $0["id"]?.string })
  }

  /// Draws what a sync brought, or took away, since the page was drawn.
  func catchUp() { if drawn != highlightIDs { redraw() } }

  func unfold(at item: FoldedItem? = nil, y: Double = 0) {
    putControlsAway()
    // Only looked into, they came from where they were before.
    if item != nil, look == nil { cameFrom = place }
    folded.close(at: item, y: y)
  }

  /// Several at once, which can be undone for a few seconds.
  func remove(_ ids: Set<String>) {
    folded.removed = (save?.highlights ?? []).filter { ids.contains($0["id"]?.string ?? "") }
    for id in ids { remove(id) }
    folded.picked = nil
    folded.refresh()
  }

  func putBackRemoved() {
    for case .object(var highlight) in folded.removed {
      guard let id = highlight["id"]?.string else { continue }
      // What was public is gone from there for good.
      for field in highlight.keys where field.hasPrefix("margin") { highlight[field] = nil }
      library.perform(.highlight(save: rkey, id: id, .object(highlight), fields: nil))
    }
    folded.removed = []
    redraw()
  }

  /// As they come in the text, if the page has said where they are.
  func highlightsInOrder(_ ids: Set<String>? = nil) -> [ReaderHighlight] {
    let order = folded.outline.highlights.map(\.id)
    return highlights.filter { ids?.contains($0.id) ?? true }.sorted {
      (order.firstIndex(of: $0.id) ?? .max) < (order.firstIndex(of: $1.id) ?? .max)
    }
  }

  func isPublic(_ ids: Set<String>) -> Bool {
    let there = (save?.highlights ?? []).filter { ids.contains($0["id"]?.string ?? "") }
    return !there.isEmpty && there.allSatisfy { $0["marginRkey"]?.string != nil }
  }

  func make(_ ids: Set<String>, public isPublic: Bool, _ acts: PublicActs) {
    let ids = highlightsInOrder(ids).map(\.id)
    acts.perform(.margin) { [library, rkey, folded] in
      try await library.makeHighlights(ids, in: rkey, public: isPublic)
      folded.picked = nil
    }
  }

  /// The passages as quotes, each with its note, under where they're from.
  func copy(_ ids: Set<String>? = nil) { UIPasteboard.general.string = quote(ids) }

  func quote(_ ids: Set<String>? = nil) -> String {
    let source = [save?.displayTitle, save?.byline].compactMap { $0 }.joined(separator: ", ")
    let quotes = highlightsInOrder(ids).map { highlight in
      let quote = highlight.words.split(separator: "\n").map { "> " + $0 }.joined(separator: "\n")
      return [quote, highlight.note].compactMap { $0 }.joined(separator: "\n\n")
    }
    return ([source] + quotes).joined(separator: "\n\n")
  }

  private func keep(_ highlight: ReaderHighlight) {
    if highlights.contains(where: { $0.id == highlight.id }) {
      library.perform(
        .highlight(
          save: rkey, id: highlight.id, highlight.json, fields: ["selector", "passage"]))
    } else if let save {
      library.perform(
        .highlight(save: rkey, id: highlight.id, highlight.json(from: save), fields: nil))
    }
  }

  // MARK: What the page reports

  fileprivate func receive(_ event: ReaderEvent) {
    switch event {
    case .ready:
      isPageReady = true
      open()
    case .opened:
      isDrawn = true
      folded.refresh()
      if let look {
        // Which of them it is, and then where it is.
        send(.outline)
        send(.show(.highlight(look.id), y: look.y - Double(webView.frame.minY)))
      }
    case .place(let place, let fraction, let atEnd, let page, let pages):
      self.fraction = fraction
      let room = room
      if room > 1 {
        // The page says it a moment after scrolling, when it could have gone on.
        turns.rest(at: settle(in: room))
      } else {
        progress = fraction
        if atEnd != isAtEnd {
          isAtEnd = atEnd
          showsActions = atEnd || showsControls
        }
      }
      self.page = page
      self.pages = pages
      moved(to: place)
    case .selecting(let active): isSelecting = active
    case .highlightSaved(let highlight) where post != nil:
      send(.removeHighlight(id: highlight.id))
      letGo()
      isAskingToSave = true
    case .highlightSaved(let highlight):
      keep(highlight)
      drawn.insert(highlight.id)
    case .highlightRemoved(let id):
      drawn.remove(id)
      library.perform(.highlight(save: rkey, id: id, nil, fields: nil))
    case .highlightTapped(let id):
      letGo()
      tappedID = id
      // Its own controls take the place of the rest.
      if id != nil {
        showsControls = false
        showsActions = isAtEnd
      }
    case .highlightAt(let box, let grow):
      highlightBox = box
      nextSize = grow
    case .touched(let drag):
      if drag { isMovedByHand = true }
      // Which way the scrolling goes says it instead.
      if drag, settings.layout == .scroll { return }
      showsControls = !drag && !showsControls
      showsActions = showsControls || (drag && isAtEnd)
    case .marks(let places, let headings):
      marks = places
      headingCount = headings
    case .outline(let outline): folded.take(outline)
    case .speech(let narration): listen(to: narration)
    case .shown(let highlights, let headings):
      folded.land(highlights, headings)
      if look != nil, landedAt == nil { land(highlights) }
    case .selectionTooLong:
      isSelectionTooLong = true
    case .footnote(let shown):
      isFootnoteShown = shown
      if shown { putControlsAway() } else if isAtEnd { showsActions = true }
    case .leapt(let from):
      if look == nil, post == nil, let place, abs(from.paragraph - place.paragraph) > 2 {
        earlierPlace = from
      }
    case .pictureTapped(let address, let whole, let alt, let box):
      Task { await enlarge(address, whole: whole, alt: alt, box) }
    case .videoTapped(let id, let start): play(id, from: start)
    case .linkTapped(let url, let text, let box):
      guard let link = URL.ofLink(url) else { return }
      if link.scheme == "mailto" {
        UIApplication.shared.open(link)
      } else {
        tappedLink = TappedLink(address: url, url: link, text: text, box: box.rect)
      }
    }
  }

  private func land(_ tops: [Double]) {
    let index = folded.outline.highlights.firstIndex { $0.id == look?.id }
    landedAt = index.flatMap {
      tops.indices.contains($0) ? tops[$0] + Double(webView.frame.minY) : nil
    }
  }

  /// To another page, or most of the way to the next screen.
  private func hasReadOn(to place: Place) -> Bool {
    guard let from = lookedFrom, isMovedByHand, place != from.place else {
      lookedFrom = (place, fraction)
      return false
    }
    return settings.layout == .pages
      || abs(fraction - from.fraction) * room > 0.4 * webView.scrollView.bounds.height
  }

  private func moved(to place: Place) {
    // The voice says where the reader is.
    if isSitting || isHeard || behind != nil { return }
    let isSame = place == self.place
    self.place = place
    if post != nil { return }
    if look != nil {
      guard hasReadOn(to: place) else {
        openedAt = place
        return
      }
      look = nil
      library.beginReading(rkey, at: lookedAt)
    }
    guard let openedAt else {
      openedAt = place
      return
    }
    if !hasMoved, place == openedAt { return }
    // Said again as the page comes to rest.
    if hasMoved, isSame {
      cameFrom = nil
      return
    }
    hasMoved = true
    earlierPlace = nil
    if let cameFrom, abs(cameFrom.paragraph - place.paragraph) > 2 { earlierPlace = cameFrom }
    cameFrom = nil
    keepSoon()
  }

  /// Not each time: scrolling reports several a second.
  private func keepSoon() {
    keeping =
      keeping
      ?? Task { [weak self] in
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled, let self else { return }
        keeping = nil
        if let place = self.place { library.keep(place, in: rkey) }
      }
  }
}

extension ReaderSettings {
  /// The same for every text, on this phone.
  static var saved: ReaderSettings {
    UserDefaults.standard.data(forKey: "reader")
      .flatMap { try? JSONDecoder().decode(ReaderSettings.self, from: $0) } ?? ReaderSettings()
  }

  func save() {
    UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: "reader")
  }
}

extension ReaderHighlight {
  /// Nil for one with no quote to find.
  init?(_ json: JSONValue) {
    guard let data = try? JSONEncoder().encode(json),
      let highlight = try? JSONDecoder().decode(ReaderHighlight.self, from: data)
    else { return nil }
    self = highlight
  }

  /// The passage as it's read: a line per block, and no spaces but between words.
  var words: String {
    passage ?? selector.exact.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }

  var json: JSONValue {
    guard let data = try? JSONEncoder().encode(self),
      let json = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return .null }
    return json
  }

  /// A new one says where it's from, as the web app's do (`useHighlights`).
  func json(from save: Save) -> JSONValue {
    guard case .object(var highlight) = json else { return .null }
    if save.webURL != nil { highlight["sourceUrl"] = .string(save.url) }
    if let title = save.title, !title.isEmpty { highlight["sourceTitle"] = .string(title) }
    return .object(highlight)
  }
}

extension ReaderController: WKNavigationDelegate {
  // The page is loaded once and never goes anywhere.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
  ) async -> WKNavigationActionPolicy {
    action.navigationType == .other && action.request.url?.absoluteString == "about:blank"
      ? .allow : .cancel
  }

  // iOS ends a web view's process when memory runs short. The page says it's ready
  // again, and the text opens where it was.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    isPageReady = false
    isDrawn = false
    letGo()
    webView.loadHTMLString(Self.readerPage, baseURL: nil)
  }
}

/// The web view holds on to its message handler, so it's given this rather than the
/// controller, which holds the web view.
private final class MessageRelay: NSObject, WKScriptMessageHandler {
  private weak var controller: ReaderController?

  init(to controller: ReaderController) { self.controller = controller }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard JSONSerialization.isValidJSONObject(message.body),
      let data = try? JSONSerialization.data(withJSONObject: message.body)
    else { return }
    do {
      controller?.receive(try JSONDecoder().decode(ReaderEvent.self, from: data))
    } catch {
      assertionFailure("Unreadable message from the reader page: \(error)")
    }
  }
}
