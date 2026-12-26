import SwiftUI

/// How far through. It only says so: turning pages, or scrolling, is how to get anywhere.
struct ProgressLine: View {
  let reader: ReaderController
  /// How much of each end round corners take. The start's is full from the first page on, so
  /// that a page or two still shows.
  let hem: Double
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    GeometryReader { line in
      Color.accentColor
        .frame(
          width: max(line.size.height, hem) + max(0, line.size.width - 2 * hem) * reader.progress
        )
        // A page's turn, at its own pace (TURN_MS in shared/reader/paginator.ts). Scrolling
        // moves it a frame at a time.
        .animation(
          reader.settings.layout == .pages && !reducesMotion
            ? .timingCurve(0.22, 1, 0.36, 1, duration: 0.34) : nil, value: reader.progress)
    }
    .background(Color(.tertiarySystemFill))
    .accessibilityElement()
    .accessibilityLabel("Position")
    .accessibilityValue(position)
    .accessibilityIdentifier("position")
  }

  private var position: String {
    if let page = reader.page, let pages = reader.pages { return "Page \(page) of \(pages)" }
    return reader.fraction.formatted(.percent.precision(.fractionLength(0)))
  }
}
