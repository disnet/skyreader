import SwiftUI
import UIKit

/// The page stepping back from the reader, until it lies small between its neighbours in the
/// Queue. A finger moves it, and it comes to rest at one end or the other.
@MainActor @Observable
final class StepBack {
  /// From 0, filling the screen, to 1, all the way back.
  private(set) var amount = 0.0
  /// Where it rests, or is on its way to.
  private(set) var isBack = false
  /// Back at all, or held. It isn't there to be read then.
  private(set) var isOut = false
  /// How far up it has been moved from where it lies.
  private(set) var raised = 0.0
  /// Sent off, and not coming back.
  private(set) var isLeaving = false
  @ObservationIgnored private var restedAt = ContinuousClock.now
  /// Long enough where it is for a flick to be meant for it: one that sent it back may have
  /// been the first of a few.
  var hasSettled: Bool { isBack && ContinuousClock.now - restedAt > .seconds(0.8) }
  /// How far a finger goes to take it all the way.
  @ObservationIgnored var reach = 340.0

  func move(to amount: Double) {
    guard !isLeaving else { return }
    if !isOut { isOut = true }
    // On past its place it gives a little. It never grows larger than the screen.
    self.amount = amount > 1 ? 1 + (amount - 1) * 0.12 : max(0, amount)
  }

  func raise(by distance: Double) {
    guard !isLeaving else { return }
    amount = 1
    raised = distance
  }

  func rest(back: Bool) {
    guard !isLeaving else { return }
    if back != isBack { restedAt = .now }
    isBack = back
    isOut = back
    animate(.spring(duration: 0.45, bounce: 0.12)) {
      amount = back ? 1 : 0
      raised = 0
    }
  }

  /// Back, if it isn't yet, and off the top of the screen.
  func leave(past height: Double, then finish: @escaping () -> Void) {
    guard !isLeaving else { return }
    let wasBack = isBack
    if !wasBack { rest(back: true) }
    isLeaving = true
    if UIAccessibility.isReduceMotionEnabled { return finish() }
    Task {
      if !wasBack { try? await Task.sleep(for: .seconds(0.38)) }
      animate(.easeIn(duration: 0.28)) { raised = height }
      try? await Task.sleep(for: .seconds(0.28))
      finish()
    }
  }

  private func animate(_ animation: Animation, _ change: () -> Void) {
    withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : animation, change)
  }
}

/// Draws its content anew for each step of an animation, not only for its ends: what's drawn
/// doesn't all change in step.
struct Stepped<Content: View>: View, Animatable {
  var back: Double
  var lift: Double
  @ViewBuilder let content: (_ back: Double, _ lift: Double) -> Content

  nonisolated var animatableData: AnimatablePair<Double, Double> {
    get { AnimatablePair(back, lift) }
    set { (back, lift) = (newValue.first, newValue.second) }
  }

  var body: some View { content(back, lift) }
}
