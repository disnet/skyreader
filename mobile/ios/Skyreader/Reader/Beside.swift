import SwiftUI

/// Puts something next to a part of the page: above it, or else below, or else over its end.
/// Always at the left of the text, so it stays put from one part to the next.
struct Beside: Layout {
  /// On the screen, as the insets are.
  let part: CGRect
  /// What's to be kept clear.
  let insets: EdgeInsets
  /// Past a highlight's handles.
  private let gap = 18.0
  private let margin = 12.0
  /// The text has no more than this (`max-width` in mobile/reader/reader.css), in the middle.
  private let widestText = 680.0

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let widest = ProposedViewSize(
      width: min(360, bounds.width - insets.leading - insets.trailing - 2 * margin), height: nil)
    for subview in subviews {
      let size = subview.sizeThatFits(widest)
      let highest = bounds.minY + insets.top + margin
      let lowest = bounds.maxY - insets.bottom - margin - size.height
      let above = bounds.minY + part.minY - gap - size.height
      let below = bounds.minY + part.maxY + gap
      let y = above >= highest ? above : min(below, max(highest, lowest))
      let x = bounds.minX + max(insets.leading + margin, (bounds.width - widestText) / 2)
      subview.place(at: CGPoint(x: x, y: y), proposal: widest)
    }
  }
}
