import SkyreaderKit
import SwiftUI

/// The Desk with one of its pieces open.
@MainActor
struct DeskAround {
  let library: LibraryModel
  let open: String
  /// The open one with those on the Desk, from left to right.
  let pieces: [Save]
  /// How a piece looked when it was left, if that's known.
  let picture: (String) -> PagePicture?
  let show: (String) -> Void
  let choose: (String) -> Void
  /// Has the open one stay on the Desk, or lets the next one opened take its place.
  let keep: (Bool) -> Void
  /// They're a site's posts instead, which have a page and a ground but no Desk.
  var isOfPosts = false

  var hasEmptyPlace: Bool { !isOfPosts }
  var count: Int { pieces.count }
  var index: Int? { pieces.firstIndex { $0.rkey == open } }
  var opened: Save? { beside(0) }
  var before: Save? { beside(-1) }
  var after: Save? { beside(1) }

  func go(_ side: Int) { if let next = beside(side) { show(next.rkey) } }

  /// The next one opened takes its place.
  func isLoose(_ save: Save) -> Bool { !isOfPosts && library.desk.loose == save.rkey }
  var isOpenKept: Bool { library.desk.pieces.contains(open) && library.desk.loose != open }

  private func beside(_ side: Int) -> Save? {
    guard let place = index.map({ $0 + side }), pieces.indices.contains(place) else { return nil }
    return pieces[place]
  }
}

/// A piece as a card: how it looked, or its title until the text is there.
struct PieceFace: View {
  let save: Save
  let picture: UIImage?
  let layout: PageLayout

  var body: some View {
    ZStack(alignment: .topLeading) {
      Color(.page)
      if let picture {
        Image(uiImage: picture).offset(x: layout.origin.x, y: layout.origin.y)
      } else {
        VStack(alignment: .leading, spacing: 10) {
          Text(save.displayTitle).font(.system(size: 28, weight: .bold, design: .serif))
          if let byline = save.byline {
            Text(byline).font(.system(size: 18)).foregroundStyle(.secondary)
          }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, layout.origin.x + 28)
        .padding(.top, layout.origin.y + layout.top + 24)
      }
    }
  }
}

/// Where one more could be.
struct EmptyPlace: View {
  let cornerRadius: Double

  var body: some View {
    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
      .strokeBorder(.secondary, style: StrokeStyle(lineWidth: 4, dash: [16, 14]))
      .overlay(alignment: .leading) {
        Image(systemName: "plus").font(.system(size: 44, weight: .medium))
          .foregroundStyle(.secondary).padding(.leading, 40)
      }
      .opacity(0.45)
  }
}

extension Desk {
  /// How a loose one lies, in degrees.
  static let tilt = -2.0
}

/// Has a piece stay on the Desk, or lets the next one opened take its place.
struct PinButton: View {
  let save: Save
  let isPinned: Bool
  let toggle: () -> Void

  var body: some View {
    Button {
      toggle()
      AccessibilityNotification.Announcement(
        isPinned ? "Unpinned from your Desk" : "Pinned to your Desk"
      ).post()
    } label: {
      Label(isPinned ? "Pinned" : "Pin", systemImage: isPinned ? "pin.fill" : "pin")
        .font(.subheadline.weight(.semibold))
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 14).frame(minHeight: 44).contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .floats(in: .capsule)
    .accessibilityLabel(
      isPinned
        ? "Unpin “\(save.displayTitle)” from your Desk" : "Pin “\(save.displayTitle)” to your Desk")
    .accessibilityInputLabels([isPinned ? "Pinned" : "Pin"])
    .accessibilityHint(
      isPinned ? "The next one you open takes its place" : "Or the next one you open takes its place")
  }
}

struct DeskDots: View {
  let desk: DeskAround

  var body: some View {
    Group {
      // More than that is no longer seen at a glance, nor does it fit.
      if desk.count > 14 {
        Text("\((desk.index ?? 0) + 1) of \(desk.count)").font(.caption2.monospacedDigit())
          .foregroundStyle(.secondary)
      } else {
        HStack(spacing: 6) {
          ForEach(Array(desk.pieces.enumerated()), id: \.element.rkey) { index, _ in
            Circle().fill(index == desk.index ? .primary : .tertiary).frame(width: 6, height: 6)
          }
        }
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// In the empty place beside the page: what was saved lately, or looked for. A link pasted here is
/// read or saved instead.
struct DeskPicker: View {
  let library: LibraryModel
  /// Those that needn't be found.
  let there: [Save]
  let layout: PageLayout
  let keyboard: Double
  /// How much is left clear before it.
  let leading: Double
  let choose: (String) -> Void
  let close: () -> Void
  @Environment(LibraryPrompts.self) private var prompts
  @State private var sought = ""
  @State private var submissions = 0

  private var found: [Save] {
    let there = Set(there.map(\.rkey))
    let isSearch = !sought.allSatisfy(\.isWhitespace)
    let saves = isSearch ? library.library.search(sought) : library.library.inbox
    return Array(saves.lazy.filter { !there.contains($0.rkey) }.prefix(30))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      FindField("Search, or paste a link", text: $sought, id: "find-piece", offersPaste: true)
        .onSubmit { submissions += 1 }
        .padding(.horizontal, 12).padding(.top, 12)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          let input = AddInput(sought)
          let isAddress = ![.empty, .words].contains(input)
          if isAddress {
            AddressCard(
              input: input, submissions: submissions, read: { choose($0.rkey) }, saved: close,
              follow: {
                // Over this, which something added there can then be read from.
                prompts.adding = Adding(text: sought, isToFollow: true, read: choose)
              }
            )
            .id(input)
            .padding(.vertical, 14)
            Divider()
          }
          if sought.isEmpty {
            Text("Recently saved").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
              .padding(.top, 10).padding(.bottom, 4).accessibilityAddTraits(.isHeader)
          }
          let found = found
          if found.isEmpty, !isAddress {
            Text(
              sought.isEmpty
                ? "Nothing else in your Queue." : "Nothing you’ve saved matches that."
            )
            .foregroundStyle(.secondary).padding(.vertical, 16)
          }
          ForEach(found) { save in
            Button {
              choose(save.rkey)
            } label: {
              VStack(alignment: .leading, spacing: 3) {
                Text(save.displayTitle).font(.headline).lineLimit(2)
                let time = save.minutesLeft.map { Save.duration(minutes: $0) + " left" }
                let about = [save.byline, time].compactMap { $0 }
                if !about.isEmpty {
                  Text(about.joined(separator: " · ")).font(.subheadline)
                    .foregroundStyle(.secondary).lineLimit(1)
                }
              }
              .multilineTextAlignment(.leading)
              .padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .accessibilityIdentifier("pick")
            Divider()
          }
        }
        .padding(.horizontal, 18).padding(.bottom, 20)
      }
      .scrollIndicators(.hidden)
      .scrollDismissesKeyboard(.interactively)
    }
    .buttonStyle(.plain)
    .background(Color(.page), in: .rect(cornerRadius: 26, style: .continuous))
    .clipShape(.rect(cornerRadius: 26, style: .continuous))
    .compositingGroup()
    .shadow(color: .black.opacity(0.24), radius: 24, y: 8)
    // A swipe back takes it away. What it lists scrolls the other way.
    .simultaneousGesture(
      DragGesture(minimumDistance: 20).onEnded {
        let way = $0.translation
        if way.width > 70, way.width > 2 * abs(way.height) { close() }
      }
    )
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Find something to read")
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape, close)
    .padding(.leading, layout.origin.x + leading).padding(.trailing, layout.origin.x + 14)
    .padding(.top, layout.origin.y + layout.top + 4)
    .padding(.bottom, max(keyboard, layout.bottom) + 10)
    .frame(maxWidth: 620)
  }
}

/// A piece on its way from its link to the Desk, off the screen's right edge.
struct FlyingCard: View {
  let title: String
  let from: CGPoint
  let done: () -> Void
  @State private var isAway = false

  var body: some View {
    GeometryReader { screen in
      Text(title).font(.system(.footnote, design: .serif, weight: .bold)).lineLimit(4)
        .foregroundStyle(Color(.label))
        .padding(12).frame(width: 96, height: 128, alignment: .topLeading)
        .background(Color(.page), in: .rect(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.24), radius: 12, y: 4)
        .scaleEffect(isAway ? 1 : 0.4)
        .position(
          x: isAway ? screen.size.width + 60 : min(from.x, screen.size.width - 60),
          y: isAway ? 0.4 * screen.size.height : from.y)
    }
    .ignoresSafeArea()
    .allowsHitTesting(false)
    .accessibilityHidden(true)
    .task {
      withAnimation(.easeInOut(duration: 0.8)) { isAway = true }
      try? await Task.sleep(for: .seconds(0.85))
      done()
    }
  }
}
