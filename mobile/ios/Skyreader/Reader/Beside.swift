import SwiftUI

/// Puts something next to a part of the page: above it, or else below, or else over its end.
/// At the left of a phone's screen, so it stays put from one part to the next. On a wide
/// screen, at the left of the part, which could be in a column of its own.
struct Beside: Layout {
  /// On the screen, as the insets are.
  let part: CGRect
  /// What's to be kept clear.
  let insets: EdgeInsets
  /// Past a highlight's handles.
  private let gap = 18.0
  private let margin = 12.0

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let widest = ProposedViewSize(
      width: min(280, bounds.width - insets.leading - insets.trailing - 2 * margin), height: nil)
    for subview in subviews {
      let size = subview.sizeThatFits(widest)
      let highest = bounds.minY + insets.top + margin
      let lowest = bounds.maxY - insets.bottom - margin - size.height
      let above = bounds.minY + part.minY - gap - size.height
      let below = bounds.minY + part.maxY + gap
      let y = above >= highest ? above : min(below, max(highest, lowest))
      let left = bounds.minX + insets.leading + margin
      let right = bounds.maxX - insets.trailing - margin - size.width
      let x = bounds.width < 600 ? left : min(max(bounds.minX + part.minX, left), right)
      subview.place(at: CGPoint(x: x, y: y), proposal: widest)
    }
  }
}
