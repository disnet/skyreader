import SwiftUI

/// Puts something next to a part of the page: above it, or else below, or else over its end.
struct Beside: Layout {
  /// On the screen, as the insets are.
  let part: CGRect
  /// What's to be kept clear, at the top and the bottom.
  let top: Double
  let bottom: Double
  /// Past a highlight's handles.
  private let gap = 18.0
  private let margin = 12.0

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let widest = ProposedViewSize(width: min(360, bounds.width - 2 * margin), height: nil)
    for subview in subviews {
      let size = subview.sizeThatFits(widest)
      let highest = bounds.minY + top + margin
      let lowest = bounds.maxY - bottom - margin - size.height
      let above = bounds.minY + part.minY - gap - size.height
      let below = bounds.minY + part.maxY + gap
      let y = above >= highest ? above : min(below, max(highest, lowest))
      let x = min(
        max(bounds.minX + part.midX - size.width / 2, bounds.minX + margin),
        bounds.maxX - margin - size.width)
      subview.place(at: CGPoint(x: x, y: y), proposal: widest)
    }
  }
}
