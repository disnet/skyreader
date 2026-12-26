import SwiftUI

/// How far through. It only says so: turning pages, or scrolling, is how to get anywhere.
struct ProgressLine<Track: Shape>: View {
  let reader: ReaderController
  /// Drawn along, from its start to its end.
  let track: Track
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    ZStack {
      track.stroke(Color(.tertiarySystemFill), style: progressStroke)
      // A dot at the start, which is a place too.
      track.trim(from: 0, to: max(0.001, reader.progress))
        .stroke(Color.accentColor, style: progressStroke)
    }
    // A page's turn, at its own pace (TURN_MS in shared/reader/paginator.ts). Scrolling moves
    // it a frame at a time.
    .animation(
      reader.settings.layout == .pages && !reducesMotion
        ? .timingCurve(0.22, 1, 0.36, 1, duration: 0.34) : nil, value: reader.progress
    )
    .allowsHitTesting(false)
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

private let progressStroke = StrokeStyle(lineWidth: 3, lineCap: .round)

/// Straight across the middle.
struct Across: Shape {
  func path(in rect: CGRect) -> Path {
    Path {
      $0.move(to: CGPoint(x: rect.minX, y: rect.midY))
      $0.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
    }
  }
}

/// Over the top of a sheet, from halfway round one corner to halfway round the other: further
/// down the sides, its ends would be lost at the screen's edges.
struct TopEdge: Shape {
  let cornerRadius: Double

  func path(in rect: CGRect) -> Path {
    let y = rect.minY + cornerRadius
    return Path {
      $0.addArc(
        center: CGPoint(x: rect.minX + cornerRadius, y: y), radius: cornerRadius,
        startAngle: .degrees(225), endAngle: .degrees(270), clockwise: false)
      $0.addArc(
        center: CGPoint(x: rect.maxX - cornerRadius, y: y), radius: cornerRadius,
        startAngle: .degrees(270), endAngle: .degrees(315), clockwise: false)
    }
  }
}
