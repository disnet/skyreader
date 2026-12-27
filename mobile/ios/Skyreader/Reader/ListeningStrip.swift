import SkyreaderKit
import SwiftUI

/// Under the lifted page while its text is read aloud.
struct ListeningStrip: View {
  let listening: Listening
  let stop: () -> Void
  let stepBack: () -> Void

  var body: some View {
    HStack(spacing: 0) {
      Button(action: stepBack) {
        ListeningLeft(listening: listening)
          .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
          .lineLimit(1).minimumScaleFactor(0.7)
          .padding(.leading, 12).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          .contentShape(.rect)
      }
      .accessibilityLabel("Collections and more")
      .accessibilityHint("Steps back from the page")
      button("Back 15 seconds", "gobackward.15") { listening.skip(forward: false) }
      button(
        listening.isPlaying ? "Pause" : "Play", listening.isPlaying ? "pause.fill" : "play.fill"
      ) {
        if listening.isPlaying { listening.pause() } else { listening.play() }
      }
      button("Forward 15 seconds", "goforward.15") { listening.skip(forward: true) }
      SpeedMenu(listening: listening)
      button("Stop listening", "xmark", action: stop)
    }
  }

  private func button(
    _ title: LocalizedStringKey, _ icon: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: icon).font(.title3.weight(.medium))
        .frame(width: 48, height: 48).contentShape(.rect)
    }
    .accessibilityLabel(title)
  }
}

/// On its own, as it changes all the time: what's drawn again with it would include an open menu.
private struct ListeningLeft: View {
  let listening: Listening

  var body: some View {
    let minutes = max(1, Int((listening.secondsLeft / 60).rounded()))
    Text(Save.duration(minutes: minutes) + " left")
  }
}

private struct SpeedMenu: View {
  let listening: Listening

  var body: some View {
    Menu {
      Picker("Speed", selection: .init(get: { listening.speed }, set: { listening.speed = $0 })) {
        ForEach(Listening.speeds, id: \.self) { Text(name($0)).tag($0) }
      }
    } label: {
      Text(name(listening.speed)).font(.subheadline.weight(.semibold)).monospacedDigit()
        .frame(width: 54, height: 48).contentShape(.rect)
    }
    .accessibilityLabel("Speed")
    .accessibilityValue(name(listening.speed))
  }

  private func name(_ speed: Double) -> String { speed.formatted() + "×" }
}
