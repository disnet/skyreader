import SkyreaderKit
import SwiftUI
import UIKit

/// A sheet at the bottom of the screen for what to do with the save: archive it, or pull this
/// up to file it in collections. How far through the text runs along its edge. The system's own
/// sheet won't do: nothing else opens over one that stays.
struct ReaderPanel: View {
  enum Size { case bar, half, full }

  /// How much of the screen the bar takes, over what's left clear beneath the page.
  static let barHeight = 66.0
  private static let cornerRadius = 28.0

  let reader: ReaderController
  let save: Save
  let library: LibraryModel
  @Binding var size: Size
  /// The tallest it can be, with its foot where it is.
  let room: Double
  /// What's kept clear at its foot, where the screen's edge is.
  let foot: Double
  let isOverKeyboard: Bool
  let archive: () -> Void
  let putAway: () -> Void
  @GestureState(
    resetTransaction: Transaction(
      animation: UIAccessibility.isReduceMotionEnabled ? nil : .snappy)) private var pulled = 0.0
  @FocusState private var isSearching: Bool
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    let wanted = height(size) - pulled
    let height = min(max(wanted, bar), full)
    VStack(spacing: 0) {
      // On a phone on its side, the keyboard leaves room for only so much.
      if !isOverKeyboard || room > 260 { header } else { Spacer().frame(height: 14) }
      if height > bar + 1 {
        CollectionPicker(rkey: save.rkey, library: library, isSearching: $isSearching)
          .opacity(min(1, (height - bar) / 100))
          .accessibilityAction(.escape) { go(to: .bar) }
      }
    }
    .padding(.bottom, clear)
    .frame(height: height, alignment: .top)
    .frame(maxWidth: 640)
    .clipShape(shape)
    .overlay(alignment: .top) {
      let half = 1.5
      ProgressLine(reader: reader, track: TopEdge(cornerRadius: Self.cornerRadius - half))
        // To VoiceOver it's only as tall as it looks, not all over the buttons.
        .frame(height: 3)
        .padding([.top, .horizontal], half)
    }
    .background {
      // On past its foot, for the keyboard's round corners.
      shape.fill(.thickMaterial).padding(.bottom, -60)
        .shadow(color: .black.opacity(0.12), radius: 16)
    }
    // Pulled down from the bar, it goes.
    .offset(y: max(0, bar - wanted))
    .onChange(of: isSearching) { if isSearching { go(to: .full) } }
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(size == .bar ? [] : .isModal)
  }

  private var shape: UnevenRoundedRectangle {
    UnevenRoundedRectangle(
      topLeadingRadius: Self.cornerRadius, topTrailingRadius: Self.cornerRadius, style: .circular)
  }

  private var clear: Double { isOverKeyboard ? 0 : foot }

  private var bar: Double { Self.barHeight + clear }
  private var full: Double { max(bar, room) }

  private func height(_ size: Size) -> Double {
    switch size {
    case .bar: bar
    case .half: min(full, max(360, room * 0.65))
    case .full: full
    }
  }

  private func go(to size: Size) {
    if size == .bar { isSearching = false }
    withAnimation(reducesMotion ? nil : .snappy) { self.size = size }
  }

  private var header: some View {
    VStack(spacing: 0) {
      Capsule().fill(.tertiary).frame(width: 36, height: 5).padding(.top, 10)
      HStack(spacing: 0) {
        Button {
          go(to: size == .bar ? .half : .bar)
        } label: {
          HStack(spacing: 10) {
            Image(systemName: filedIn.isEmpty ? "folder" : "folder.fill")
              .font(.title3.weight(.medium))
            Text(filedIn.isEmpty ? "Add to collection" : filedIn).lineLimit(1)
              .font(.subheadline.weight(.medium))
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 12).frame(height: 48).contentShape(.rect)
        }
        .accessibilityLabel("Collections")
        .accessibilityValue(filedIn)
        .accessibilityHint(size == .bar ? "Shows your collections" : "Closes the list")
        Button(action: archive) {
          Image(systemName: save.isArchived ? "tray.and.arrow.up" : "archivebox")
            .font(.title3.weight(.medium))
            .frame(width: 56, height: 48).contentShape(.rect)
        }
        .accessibilityLabel(save.isArchived ? "Move to Inbox" : "Archive")
      }
      .padding(.horizontal, 8).padding(.bottom, 3)
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .contentShape(.rect)
    // Ahead of the buttons: a pull that starts on one isn't a tap on it.
    .highPriorityGesture(pull)
  }

  private var filedIn: String {
    library.library.shelfCollections.filter { save.collections.contains($0.id) }
      .map(\.name).joined(separator: ", ")
  }

  private var pull: some Gesture {
    // The screen's own coordinates: the panel moves with the finger.
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($pulled) { value, pulled, _ in pulled = value.translation.height }
      .onEnded { value in
        let end = height(size) - value.predictedEndTranslation.height
        if size == .bar, end < bar - 30 { return putAway() }
        let sizes: [Size] = [.bar, .half, .full]
        go(to: sizes.min { abs(height($0) - end) < abs(height($1) - end) } ?? .bar)
      }
  }
}

/// Softens the text under the navigation bar's buttons, which float over it.
struct TopBlur: View {
  var body: some View {
    Rectangle().fill(.regularMaterial)
      .mask {
        LinearGradient(
          stops: [.init(color: .black, location: 0.55), .init(color: .clear, location: 1)],
          startPoint: .top, endPoint: .bottom)
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }
}
