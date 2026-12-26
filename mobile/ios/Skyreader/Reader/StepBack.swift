import SwiftUI
import UIKit

/// The page stepping back from the reader, until it lies small on its ground, and on into the
/// corner, leaving the ground room for more. A finger moves it, and it comes to rest at one of
/// three places.
@MainActor @Observable
final class StepBack {
  enum Stop: Int { case reading, back, corner }

  /// From 0, filling the screen, to 1, all the way back, and 2, in the corner.
  private(set) var amount = 0.0
  /// Where it rests, or is on its way to.
  private(set) var stop = Stop.reading
  /// Back at all, or held. It isn't there to be read then.
  private(set) var isOut = false
  /// How far up it has been moved from where it lies.
  private(set) var raised = 0.0
  /// How far it has gone towards the card after it, at 1, or the one before, at -1.
  private(set) var along = 0.0
  /// On its way to one of them.
  private(set) var isMovingAlong = false
  /// Coming in where another left, with nothing beside it yet.
  private(set) var isComingIn = false
  /// Moved over for the reader to find another piece.
  private(set) var isPicking = false
  /// Sent off, and not coming back.
  private(set) var isLeaving = false
  @ObservationIgnored private var restedAt = ContinuousClock.now
  /// Long enough where it is for a flick to be meant for it: one that sent it back may have
  /// been the first of a few.
  var hasSettled: Bool { stop == .back && ContinuousClock.now - restedAt > .seconds(0.8) }
  /// How far a finger goes to take it from one place to the next.
  @ObservationIgnored var reach = 340.0

  func move(to amount: Double) {
    guard !isLeaving else { return }
    if !isOut { isOut = true }
    // On past its last place it gives a little. It never grows larger than the screen.
    self.amount = amount > 2 ? 2 + (amount - 2) * 0.06 : max(0, amount)
  }

  /// Pulled up so far from the text. One long pull goes all the way, with a rest in the middle.
  func pull(by distance: Double) {
    let way = distance / reach
    move(to: way <= 1 ? way : 1 + max(0, way - 1.12) * 1.2)
  }

  /// Let go of after `distance`, on its way to `end`.
  func letGo(after distance: Double, towards end: Double) {
    // Pushed back down again, it was thought better of.
    if distance > 1.4 * reach, end > reach {
      rest(at: .corner)
    } else {
      rest(at: end > 0.4 * reach ? .back : .reading)
    }
  }

  func raise(by distance: Double) {
    guard !isLeaving else { return }
    amount = 1
    raised = distance
  }

  func rest(at stop: Stop) {
    guard !isLeaving else { return }
    if stop != self.stop { restedAt = .now }
    self.stop = stop
    isOut = stop != .reading
    animate(.spring(duration: 0.45, bounce: 0.12)) {
      amount = Double(stop.rawValue)
      raised = 0
    }
  }

  /// Back, if it isn't there, and off the top of the screen.
  func leave(past height: Double, then finish: @escaping () -> Void) {
    guard !isLeaving else { return }
    let wasBack = stop == .back
    if !wasBack { rest(at: .back) }
    isLeaving = true
    if UIAccessibility.isReduceMotionEnabled { return finish() }
    Task {
      if !wasBack { try? await Task.sleep(for: .seconds(0.38)) }
      animate(.easeIn(duration: 0.28)) { raised = height }
      try? await Task.sleep(for: .seconds(0.28))
      finish()
    }
  }

  // MARK: To either side

  func slide(by along: Double) {
    guard !isLeaving, !isMovingAlong else { return }
    self.along = along
  }

  func slideBack() {
    guard !isMovingAlong, along != 0 || isPicking else { return }
    isPicking = false
    animate(.spring(duration: 0.4, bounce: 0.1)) { along = 0 }
  }

  /// To the card beside it, which `show` then puts in the middle.
  func slide(to side: Int, then show: @escaping () -> Void) {
    guard !isMovingAlong, !isLeaving else { return }
    isMovingAlong = true
    let isStill = UIAccessibility.isReduceMotionEnabled
    if !isStill { animate(.spring(duration: 0.38, bounce: 0)) { along = Double(side) } }
    Task {
      if !isStill { try? await Task.sleep(for: .seconds(0.4)) }
      show()
      along = 0
      isPicking = false
      isMovingAlong = false
    }
  }

  func openPicker() {
    guard !isMovingAlong, !isLeaving else { return }
    if stop != .back { rest(at: .back) }
    isPicking = true
    animate(.spring(duration: 0.4, bounce: 0)) { along = 1 }
  }

  /// What was picked takes the picker's place.
  func pick(_ show: () -> Void) {
    guard isPicking, !isMovingAlong else { return }
    show()
    along = 0
    isPicking = false
    rest(at: .reading)
  }

  /// Another in the middle, from the side it was on, after one has left.
  func comeIn(from side: Int) {
    isLeaving = false
    raised = 0
    // The flick that sent the last one off may be the first of a few.
    restedAt = .now
    if UIAccessibility.isReduceMotionEnabled { return }
    isComingIn = true
    along = -Double(side)
    Task {
      // Drawn there first.
      try? await Task.sleep(for: .seconds(0.03))
      animate(.spring(duration: 0.45, bounce: 0.1)) { along = 0 }
      try? await Task.sleep(for: .seconds(0.45))
      isComingIn = false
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
  var along: Double
  @ViewBuilder let content: (_ back: Double, _ lift: Double, _ along: Double) -> Content

  nonisolated var animatableData: AnimatablePair<AnimatablePair<Double, Double>, Double> {
    get { AnimatablePair(AnimatablePair(back, lift), along) }
    set { (back, lift, along) = (newValue.first.first, newValue.first.second, newValue.second) }
  }

  var body: some View { content(back, lift, along) }
}
