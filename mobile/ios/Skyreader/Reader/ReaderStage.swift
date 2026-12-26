import SkyreaderKit
import SwiftUI
import UIKit

/// The page as a card on a ground. Lifted a little, there's a strip under it for what to do
/// with the save. Stepped right back, there's room for its collections, and it's thrown off
/// the top to archive it.
struct ReaderStage<Page: View>: View {
  let reader: ReaderController
  let step: StepBack
  let save: Save?
  let library: LibraryModel
  let layout: PageLayout
  let isLifted: Bool
  let archive: () -> Void
  let putAway: () -> Void
  let openSave: (String) -> Void
  let page: Page

  @GestureState private var isHeld = false
  @GestureState private var isPinched = false

  var body: some View {
    GeometryReader { screen in
      let size = screen.size
      Stepped(back: step.amount, lift: isLifted ? 1 : 0) { back, lifted in
        // One movement: what it was lifted by goes as it steps back.
        let lift = lifted * (1 - min(1, max(0, back)))
        ZStack(alignment: .top) {
          Color(.ground)
          if step.isOut || back > 0, let save {
            Surroundings(
              reader: reader, save: save, library: library, layout: layout, size: size,
              back: back
            ) {
              // Here again, it's to be read.
              step.rest(back: false)
              openSave($0)
            }
            .accessibilityElement(children: .contain)
            .accessibilityAction(.escape) { step.rest(back: false) }
            .allowsHitTesting(step.isBack && !step.isLeaving)
          }
          card(size, back: back, lift: lift)
          if isLifted, let save {
            strip(save)
              .opacity(lift * (1 - 5 * back))
              // The pull goes on once it has faded.
              .contentShape(.rect)
              .highPriorityGesture(pull)
              .allowsHitTesting(!step.isBack)
              .accessibilityHidden(step.isOut)
              .frame(height: size.height, alignment: .bottom)
              .transition(.opacity)
          }
        }
        .frame(width: size.width, height: size.height)
      }
      .onChange(of: size.height, initial: true) { step.reach = size.height * 0.4 }
    }
    .ignoresSafeArea()
    .onChange(of: step.isOut) { if step.isOut { reader.send(.marks) } }
    // One cut short doesn't say that it ended.
    .onChange(of: isHeld || isPinched) { if !isHeld, !isPinched { step.rest(back: step.isBack) } }
    .sensoryFeedback(.impact(weight: .light), trigger: step.isBack)
  }

  private func card(_ size: CGSize, back: Double, lift: Double) -> some View {
    let corner = layout.cornerRadius
    let shape = RoundedRectangle(
      cornerRadius: corner * min(1, max(0, 3 * back)), style: .continuous)
    // The small lift is only drawn, over the page: anything done to the page itself while a
    // finger scrolls it can end the scroll.
    return
      page
      .accessibilityHidden(step.isOut)
      .overlay {
        progress(back: back, lift: lift)
        if lift > 0 {
          Ring(card: layout.lifted(by: lift), cornerRadius: corner * min(1, lift))
            .fill(
              Color(.ground).shadow(.inner(color: .black.opacity(0.22 * lift), radius: 12, y: 4)),
              style: FillStyle(eoFill: true)
            )
            .allowsHitTesting(false).accessibilityHidden(true)
        }
        if step.isOut || back > 0 {
          HighlightTicks(reader: reader).opacity(back)
        }
        if step.isOut { lid(size) }
      }
      .frame(width: size.width, height: size.height)
      .clipShape(shape)
      .background {
        shape.fill(Color(.page))
          .shadow(color: .black.opacity(0.24 * max(0, 2 * back - 1)), radius: 24, y: 8)
      }
      .scaleEffect(PageLayout.scale(back))
      .offset(y: -0.01 * back * size.height - step.raised)
  }

  /// Under the text while it's read, and along the card's edge once it's lifted.
  private func progress(back: Double, lift: Double) -> some View {
    let card = layout.lifted(by: 1)
    func between(_ flat: Double, _ lifted: Double) -> Double { flat + (lifted - flat) * lift }
    return VStack {
      Spacer()
      ProgressLine(reader: reader, hem: 0.8 * layout.cornerRadius * lift)
        .frame(height: between(3, 4))
        .clipShape(.rect(cornerRadius: between(1.5, 0)))
    }
    .padding(.horizontal, between(layout.origin.x + 20, card.leading))
    .padding(.bottom, between(layout.bottom - 6, card.bottom))
    .opacity(1 - 2 * back)
    .allowsHitTesting(false)
    .accessibilityHidden(step.isOut)
  }

  // MARK: Lifted

  private func strip(_ save: Save) -> some View {
    HStack(spacing: 0) {
      Button {
        step.rest(back: true)
      } label: {
        let filedIn = filedIn(save)
        HStack(spacing: 10) {
          Image(systemName: filedIn.isEmpty ? "folder" : "folder.fill")
            .font(.title3.weight(.medium))
          Text(filedIn.isEmpty ? "Add to collection" : filedIn)
            .font(.subheadline.weight(.medium))
          TimeLeft(reader: reader, save: save).font(.subheadline).foregroundStyle(.secondary)
            .layoutPriority(1)
          Spacer(minLength: 0)
        }
        .lineLimit(1)
        .padding(.horizontal, 12).frame(height: 48).contentShape(.rect)
      }
      .accessibilityLabel("Collections")
      .accessibilityValue(filedIn(save))
      .accessibilityHint("Steps back from the page")
      Button(action: archive) {
        Image(systemName: save.isArchived ? "tray.and.arrow.up" : "archivebox")
          .font(.title3.weight(.medium))
          .frame(width: 56, height: 48).contentShape(.rect)
      }
      .accessibilityLabel(save.isArchived ? "Move to Inbox" : "Archive")
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.horizontal, layout.origin.x + 8)
    .frame(maxWidth: .infinity)
    .frame(height: PageLayout.stripHeight)
    .padding(.bottom, layout.bottom)
  }

  private func filedIn(_ save: Save) -> String {
    library.library.shelfCollections.filter { save.collections.contains($0.id) }
      .map(\.name).joined(separator: ", ")
  }

  private var pull: some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($isHeld) { _, isHeld, _ in isHeld = true }
      .onChanged {
        let up = -$0.translation.height
        if step.isOut || up > 0 {
          step.move(to: up / step.reach)
        } else if up < -14 {
          putAway()
        }
      }
      .onEnded {
        step.rest(back: -$0.predictedEndTranslation.height > 0.4 * step.reach)
      }
  }

  // MARK: Stepped back

  /// Over the page while it's small: a tap reads on, and a flick up archives.
  private func lid(_ size: CGSize) -> some View {
    Color.clear.contentShape(.rect)
      .onTapGesture { step.rest(back: false) }
      .gesture(flick)
      .simultaneousGesture(spread)
      .accessibilityElement()
      .accessibilityLabel("Read on")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { step.rest(back: false) }
      .accessibilityAction(.escape) { step.rest(back: false) }
      .accessibilityAction(named: isArchived ? "Move to Inbox" : "Archive", archive)
      .accessibilityIdentifier("read-on")
  }

  private var isArchived: Bool { save?.isArchived ?? true }

  private var flick: some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($isHeld) { _, isHeld, _ in isHeld = true }
      .onChanged {
        guard !isPinched else { return }
        let up = -$0.translation.height
        if up > 0 {
          // One that's archived has nowhere to be thrown.
          step.raise(by: isArchived ? up * 0.15 : up)
        } else {
          step.raise(by: 0)
          step.move(to: 1 + up / step.reach)
        }
      }
      .onEnded {
        guard !isPinched else { return }
        let up = -$0.translation.height
        let end = -$0.predictedEndTranslation.height
        if up > 30, end > 160, !isArchived, step.hasSettled {
          archive()
        } else {
          step.rest(back: end > -0.3 * step.reach)
        }
      }
  }

  private var spread: some Gesture {
    MagnifyGesture()
      .updating($isPinched) { _, isPinched, _ in isPinched = true }
      .onChanged {
        step.raise(by: 0)
        step.move(to: 1 - ($0.magnification - 1) / 0.7)
      }
      .onEnded { _ in step.rest(back: step.amount > 0.7) }
  }
}

extension PageLayout {
  /// What the lifted card leaves for the strip, over what's clear beneath the page.
  static let stripHeight = 52.0

  /// About as round as the screen, on a phone whose screen is.
  var cornerRadius: Double { bottom > 20 ? 44 : 26 }

  func lifted(by lift: Double) -> EdgeInsets {
    EdgeInsets(
      top: 14 * lift, leading: 9 * lift, bottom: (Self.stripHeight + bottom) * lift,
      trailing: 9 * lift)
  }

  static func scale(_ back: Double) -> Double { 1 - 0.42 * back }
}

/// Everything around a card.
private struct Ring: Shape {
  let card: EdgeInsets
  let cornerRadius: Double

  func path(in rect: CGRect) -> Path {
    // On past the screen's edges, where the shadow would show too.
    var path = Path(rect.insetBy(dx: -60, dy: -60))
    path.addRoundedRect(
      in: CGRect(
        x: rect.minX + card.leading, y: rect.minY + card.top,
        width: rect.width - card.leading - card.trailing,
        height: rect.height - card.top - card.bottom),
      cornerSize: CGSize(width: cornerRadius, height: cornerRadius), style: .continuous)
    return path
  }
}

private struct TimeLeft: View {
  let reader: ReaderController
  let save: Save

  var body: some View {
    if reader.progress > 0.999 {
      Text("Finished")
    } else if let minutes = save.minutesLeft(from: reader.progress) {
      Text(Save.duration(minutes: minutes) + " left")
        .accessibilityLabel(Save.spokenDuration(minutes: minutes) + " left")
    }
  }
}

/// Down the page's right edge: where its highlights are, and which part was on the screen.
private struct HighlightTicks: View {
  let reader: ReaderController

  var body: some View {
    GeometryReader { page in
      let margin = 40.0
      let length = page.size.height - 2 * margin
      ZStack(alignment: .topTrailing) {
        Color.clear
        if let shown = reader.shownPart {
          Capsule().fill(.secondary)
            .frame(width: 4, height: max(6, (shown.upperBound - shown.lowerBound) * length))
            .offset(y: margin + shown.lowerBound * length)
        }
        ForEach(Array(reader.marks.enumerated()), id: \.offset) { _, place in
          UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 4)
            .fill(Color(.tick)).frame(width: 12, height: 8)
            .offset(y: margin + place * length - 4)
        }
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

// MARK: - Around the page

/// What the page uncovers as it steps back.
private struct Surroundings: View {
  let reader: ReaderController
  let save: Save
  let library: LibraryModel
  let layout: PageLayout
  let size: CGSize
  let back: Double
  let openSave: (String) -> Void
  /// Those next to it in the Queue, if that's where it is.
  @State private var before: Save?
  @State private var after: Save?

  var body: some View {
    // Where the page's edges come to rest.
    let top = size.height * (0.49 - PageLayout.scale(1) / 2)
    let bottom = size.height * (0.49 + PageLayout.scale(1) / 2)
    ZStack(alignment: .top) {
      if let before { neighbour(before, side: -1) }
      if let after { neighbour(after, side: 1) }
      Group {
        heading
          .padding(.top, layout.origin.y + layout.top).frame(height: top)
        CollectionChips(save: save, library: library)
          .padding(.top, 10).padding(.bottom, layout.bottom)
          .frame(height: size.height - bottom)
          .offset(y: bottom)
      }
      .padding(.horizontal, layout.origin.x + 16)
      .opacity(1.8 * back - 0.8)
    }
    .onAppear {
      let queue = library.library.inbox
      guard let here = queue.firstIndex(where: { $0.rkey == save.rkey }) else { return }
      before = here > 0 ? queue[here - 1] : nil
      after = here + 1 < queue.count ? queue[here + 1] : nil
    }
  }

  private var heading: some View {
    VStack(spacing: 2) {
      Text(save.displayTitle).font(.headline).accessibilityAddTraits(.isHeader)
      HStack(spacing: 0) {
        TimeLeft(reader: reader, save: save)
        let count = reader.highlights.count
        if count > 0 {
          if save.minutes != nil || reader.progress > 0.999 { Text(verbatim: " · ") }
          Text(count == 1 ? "1 highlight" : "\(count) highlights")
        }
      }
      .font(.subheadline).foregroundStyle(.secondary)
    }
    .lineLimit(1)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private func neighbour(_ save: Save, side: Double) -> some View {
    Button {
      openSave(save.rkey)
    } label: {
      VStack(alignment: .leading, spacing: 10) {
        Text(save.displayTitle).font(.system(size: 28, weight: .bold, design: .serif))
        if let byline = save.byline {
          Text(byline).font(.system(size: 18)).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
      }
      .multilineTextAlignment(.leading)
      .padding(.horizontal, 28).padding(.top, 72)
      .frame(width: size.width, height: size.height, alignment: .topLeading)
      .background(Color(.page), in: .rect(cornerRadius: layout.cornerRadius, style: .continuous))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .opacity(0.8)
    .scaleEffect(PageLayout.scale(back))
    .offset(x: side * size.width * (1.08 - 0.46 * back), y: -0.01 * back * size.height)
    .accessibilityHint(side < 0 ? "Before this in the Queue" : "Next in the Queue")
  }
}

/// The collections nearest to hand, as many as there's room for, and a way to the rest.
private struct CollectionChips: View {
  let save: Save
  let library: LibraryModel
  /// Fullest first. A phone on its side has no room for the hint.
  private struct Fit: Hashable {
    let count: Int
    let hasHint: Bool
    static let all =
      (2...8).reversed().map { Fit(count: $0, hasHint: true) }
      + (0...5).reversed().map { Fit(count: $0, hasHint: false) }
  }
  @State private var showsAll = false
  /// Chosen once, so that none moves when it's tapped.
  @State private var offered: [String] = []

  var body: some View {
    ViewThatFits(in: .vertical) {
      ForEach(Fit.all, id: \.self) { fit in
        VStack(spacing: 6) {
          chips(fit.count)
          if fit.hasHint {
            Text(save.isArchived ? "Tap to read on" : "Flick up to archive, tap to read on")
              .font(.footnote).foregroundStyle(.secondary)
              .accessibilityHidden(true)
          }
        }
      }
    }
    .frame(maxWidth: 560, maxHeight: .infinity)
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .sensoryFeedback(.selection, trigger: save.collections)
    .onAppear(perform: choose)
    .sheet(isPresented: $showsAll, onDismiss: choose) {
      CollectionPicker(rkey: save.rkey, library: library)
        .padding(.top, 24)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
  }

  /// Those it's in, then the pinned ones, then the rest.
  private func choose() {
    let all = library.library.shelfCollections
    // As it is now: a sheet closing still has the save it was opened with.
    let filed = library.library.saves[save.rkey]?.collections ?? []
    offered =
      (all.filter { filed.contains($0.id) }
      + all.filter { !filed.contains($0.id) }).map(\.id)
  }

  private func chips(_ count: Int) -> some View {
    CentredRows(spacing: 8) {
      ForEach(offered.prefix(count), id: \.self) { id in
        if let collection = library.library.collections[id] { chip(collection) }
      }
      Button {
        showsAll = true
      } label: {
        Group {
          if offered.isEmpty {
            Label("Add to collection", systemImage: "folder.badge.plus")
          } else {
            Image(systemName: "ellipsis")
          }
        }
        .chip(isOn: false)
      }
      .accessibilityLabel("All collections")
    }
  }

  private func chip(_ collection: ShelfCollection) -> some View {
    let isIn = save.collections.contains(collection.id)
    return Button {
      library.perform(.collect(collection: collection.id, save: save.rkey, on: !isIn))
    } label: {
      Text(collection.name).frame(maxWidth: 200).fixedSize().chip(isOn: isIn)
    }
    .disabled(!isIn && collection.isFull)
    .accessibilityAddTraits(isIn ? .isSelected : [])
  }
}

extension View {
  fileprivate func chip(isOn: Bool) -> some View {
    font(.subheadline.weight(isOn ? .semibold : .regular)).lineLimit(1)
      .foregroundStyle(isOn ? Color(.onAccent) : .primary)
      .padding(.horizontal, 14).frame(minHeight: 36)
      .background(isOn ? Color.accentColor : Color(.chip), in: .capsule)
      .frame(minHeight: 44).contentShape(.rect)
  }
}

/// One after another, on as many rows as they need, each row in the middle.
private struct CentredRows: Layout {
  let spacing: Double

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let rows = rows(within: proposal.width ?? .infinity, subviews)
    return CGSize(
      width: proposal.width ?? rows.map(\.width).max() ?? 0, height: rows.map(\.height).reduce(0, +)
    )
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for row in rows(within: bounds.width, subviews) {
      var x = bounds.midX - row.width / 2
      for (index, size) in row.items {
        subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
        x += size.width + spacing
      }
      y += row.height
    }
  }

  private struct Row {
    var items: [(index: Int, size: CGSize)] = []
    var width = 0.0
    var height = 0.0
  }

  private func rows(within width: Double, _ subviews: Subviews) -> [Row] {
    var rows: [Row] = []
    for (index, subview) in subviews.enumerated() {
      let size = subview.sizeThatFits(.unspecified)
      if rows.isEmpty || rows[rows.count - 1].width + spacing + size.width > width {
        rows.append(Row())
      }
      var row = rows.removeLast()
      row.width += (row.items.isEmpty ? 0 : spacing) + size.width
      row.height = max(row.height, size.height)
      row.items.append((index, size))
      rows.append(row)
    }
    return rows
  }
}

extension UIColor {
  private convenience init(_ light: UInt32, dark: UInt32) {
    self.init {
      let hex = $0.userInterfaceStyle == .dark ? dark : light
      func part(_ shift: UInt32) -> CGFloat { CGFloat((hex >> shift) & 0xFF) / 255 }
      return UIColor(red: part(16), green: part(8), blue: part(0), alpha: 1)
    }
  }

  /// The reader page's own background (`--bg` in mobile/reader/reader.css).
  static let page = UIColor(0xFFFFFF, dark: 0x1A1A1A)
  /// What the page lies on.
  fileprivate static let ground = UIColor(0xD5E4EF, dark: 0x0C1A25)
  fileprivate static let chip = UIColor(0xFFFFFF, dark: 0x24313C)
  fileprivate static let onAccent = UIColor(0xFFFFFF, dark: 0x06243F)
  fileprivate static let tick = UIColor(0xE2B100, dark: 0xE3B94A)
}
