import SkyreaderKit
import SwiftUI
import UIKit

/// The page as a card on a ground. Lifted a little, there's a strip under it for what to do
/// with the save. Stepped right back, there's room for more (`Ground`), and it's thrown off
/// the top to archive it. In the corner, there's room for the rest.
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
  @State private var panel = GroundPanel.all
  @State private var touch = GroundTouch()
  /// How much of the screen the keyboard has.
  @State private var keyboard = 0.0

  var body: some View {
    GeometryReader { screen in
      let size = screen.size
      let backdrop = Backdrop(size: size, layout: layout)
      Stepped(back: step.amount, lift: isLifted ? 1 : 0) { back, lifted in
        // One movement: what it was lifted by goes as it steps back.
        let lift = lifted * (1 - min(1, max(0, back)))
        let corner = max(0, back - 1)
        ZStack(alignment: .top) {
          Color(.ground)
          if step.isOut || back > 0, let save {
            Group {
              Surroundings(
                reader: reader, save: save, library: library, backdrop: backdrop,
                back: min(1, back), corner: corner
              ) {
                // Here again, it's to be read.
                step.rest(at: .reading)
                openSave($0)
              }
              Ground(
                reader: reader, step: step, save: save, library: library, panel: $panel,
                touch: touch, backdrop: backdrop, corner: corner, keyboard: keyboard,
                archive: archive
              )
              .frame(height: size.height - backdrop.groundTop(1))
              .simultaneousGesture(groundPull)
              .offset(y: backdrop.groundTop(corner))
              .opacity(1.8 * back - 0.8)
            }
            .accessibilityElement(children: .contain)
            .accessibilityAction(.escape) { goBack() }
            .allowsHitTesting(step.stop != .reading && !step.isLeaving)
          }
          card(backdrop, back: back, lift: lift)
          if isLifted, let save {
            Group {
              if reader.folded.isOpen { FoldedStrip(reader: reader) } else { strip(save) }
            }
            .buttonStyle(.plain)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .padding(.horizontal, layout.origin.x + 8)
            .frame(maxWidth: .infinity)
            .frame(height: PageLayout.stripHeight)
            .padding(.bottom, layout.bottom)
            .opacity(lift * (1 - 5 * back))
            // The pull goes on once it has faded.
            .contentShape(.rect)
            .highPriorityGesture(pull, including: reader.folded.isOpen ? .subviews : .all)
            .allowsHitTesting(step.stop == .reading)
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
    .onChange(of: reader.settings) { if step.isOut { reader.send(.marks) } }
    // Only Appearance has room beneath a page that isn't in the corner.
    .onChange(of: step.stop) {
      if step.stop == .reading || (step.stop == .back && panel != .appearance) { panel = .all }
    }
    // One cut short doesn't say that it ended.
    .onChange(of: isHeld || isPinched) {
      guard !isHeld, !isPinched else { return }
      step.rest(at: step.stop)
      Task { touch.letGo() }
    }
    .onReceive(
      NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)
    ) {
      let frame = $0.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
      keyboard = max(0, layout.height - (frame?.minY ?? .infinity))
    }
    .sensoryFeedback(.impact(weight: .light), trigger: step.stop)
  }

  private func goBack() {
    if panel != .all {
      panel = .all
    } else {
      step.rest(at: step.stop == .corner ? .back : .reading)
    }
  }

  private func card(_ backdrop: Backdrop, back: Double, lift: Double) -> some View {
    let size = backdrop.size
    let corner = layout.cornerRadius
    let away = max(0, back - 1)
    let shape = RoundedRectangle(
      cornerRadius: corner * min(1, max(0, 3 * back)) + 40 * away, style: .continuous)
    // The small lift is only drawn, over the page: anything done to the page itself while a
    // finger scrolls it can end the scroll.
    return
      page
      .accessibilityHidden(step.isOut || reader.folded.isOpen)
      .overlay {
        if reader.folded.isOpen, let save {
          FoldedPage(
            reader: reader, save: save, layout: layout, height: size.height, keyboard: keyboard
          )
          .accessibilityHidden(step.isOut)
        }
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
          HighlightTicks(reader: reader).opacity(min(1, back))
        }
        if step.isOut { lid(size) }
      }
      .frame(width: size.width, height: size.height)
      .clipShape(shape)
      .background {
        shape.fill(Color(.page))
          .shadow(color: .black.opacity(0.24 * max(0, 2 * back - 1)), radius: 24, y: 8)
      }
      .scaleEffect(backdrop.scale(back: min(1, back), corner: away))
      .offset(backdrop.offset(back: min(1, back), corner: away))
      .offset(y: -step.raised)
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
        step.rest(at: .back)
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
      .accessibilityLabel("Collections and more")
      .accessibilityValue(filedIn(save))
      .accessibilityHint("Steps back from the page")
      let count = reader.highlights.count
      if count > 0 {
        Button {
          reader.fold(to: .highlights)
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "highlighter").font(.body.weight(.medium))
            Text(count, format: .number).font(.subheadline.weight(.semibold))
          }
          .padding(.horizontal, 10).frame(height: 48).contentShape(.rect)
        }
        .accessibilityLabel(count == 1 ? "1 highlight" : "\(count) highlights")
        .accessibilityIdentifier("highlights")
      }
      Button(action: archive) {
        Image(systemName: save.isArchived ? "tray.and.arrow.up" : "archivebox")
          .font(.title3.weight(.medium))
          .frame(width: 56, height: 48).contentShape(.rect)
      }
      .accessibilityLabel(save.isArchived ? "Move to Inbox" : "Archive")
    }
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
          step.pull(by: up)
        } else if up < -14 {
          putAway()
        }
      }
      .onEnded {
        step.letGo(
          after: -$0.translation.height, towards: -$0.predictedEndTranslation.height)
      }
  }

  // MARK: Stepped back

  /// Over the page while it's small: a tap reads on, and a flick up archives.
  private func lid(_ size: CGSize) -> some View {
    Color.clear.contentShape(.rect)
      .onTapGesture { step.rest(at: .reading) }
      .gesture(flick)
      .simultaneousGesture(spread)
      .accessibilityElement()
      .accessibilityLabel("Read on")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { step.rest(at: .reading) }
      .accessibilityAction(.escape) { goBack() }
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
        if step.stop == .corner {
          step.move(to: 2 + min(0, max(-1, up / step.reach)))
        } else if up > 0 {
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
        if step.stop == .corner {
          step.rest(at: end > -0.3 * step.reach ? .corner : .back)
        } else if up > 30, end > 160, !isArchived, step.hasSettled {
          archive()
        } else {
          step.rest(at: end > -0.3 * step.reach ? .back : .reading)
        }
      }
  }

  private var spread: some Gesture {
    MagnifyGesture()
      .updating($isPinched) { _, isPinched, _ in isPinched = true }
      .onChanged {
        let from = Double(step.stop.rawValue)
        if step.stop == .back { step.raise(by: 0) }
        step.move(to: min(from, from * (1 - ($0.magnification - 1) / 0.7)))
      }
      .onEnded { _ in
        step.rest(at: step.amount > 0.7 * Double(step.stop.rawValue) ? step.stop : .reading)
      }
  }

  /// The ground, pulled up for more or down again. What it lists scrolls first.
  private var groundPull: some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($isHeld) { _, isHeld, _ in isHeld = true }
      .onChanged {
        let way = $0.translation
        if touch.pull == nil {
          let isUpright = abs(way.height) > abs(way.width)
          let hasRoom = step.stop == .back || (way.height > 0 && touch.isListAtTop)
          touch.pull = isUpright && hasRoom
        }
        guard touch.pull == true else { return }
        let from = Double(step.stop.rawValue)
        let to = from - way.height / step.reach
        step.move(to: step.stop == .corner ? max(1, to) : to)
      }
      .onEnded {
        let wasPull = touch.pull == true
        touch.letGo()
        guard wasPull else { return }
        let end = -$0.predictedEndTranslation.height / step.reach
        if step.stop == .corner {
          panel = end < -0.3 ? .all : panel
          step.rest(at: end < -0.3 ? .back : .corner)
        } else {
          panel = end > 0.3 ? .all : panel
          step.rest(at: end > 0.3 ? .corner : end < -0.3 ? .reading : .back)
        }
      }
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
}

/// Where the page goes as it steps back, and where that leaves the ground.
struct Backdrop {
  let size: CGSize
  let layout: PageLayout
  private static let cornerScale = 0.15

  /// Under the clock, and the title over the page.
  private var cardTop: Double {
    max(0.125 * size.height, layout.origin.y + layout.top + 46)
  }
  private var cornerTop: Double { max(40, layout.origin.y + layout.top + 8) }
  private var backScale: Double {
    max(0.2, (groundTop(0) - 0.02 * size.height - cardTop) / size.height)
  }

  /// `corner` is from 0, stepped back, to 1.
  func groundTop(_ corner: Double) -> Double {
    // On its side, a phone has room for the collections and the buttons, and the page gets less.
    let back = min(0.685 * size.height, size.height - layout.bottom - 160)
    return back + corner * (cornerTop + Self.cornerScale * size.height + 16 - back)
  }

  func scale(back: Double, corner: Double) -> Double {
    1 - (1 - backScale) * back - (backScale - Self.cornerScale) * corner
  }

  func offset(back: Double, corner: Double) -> CGSize {
    let lying = cardTop + backScale * size.height / 2 - size.height / 2
    let put = cornerTop + Self.cornerScale * size.height / 2 - size.height / 2
    let aside = headingLeading - 16 - Self.cornerScale * size.width / 2 - size.width / 2
    return CGSize(width: corner * aside, height: back * lying + corner * (put - lying))
  }

  /// To either side of the page.
  func besideOffset(back: Double) -> CGSize {
    CGSize(
      width: size.width * (1.08 + (backScale + 0.05 - 1.08) * back),
      height: offset(back: back, corner: 0).height)
  }

  /// Over the page once it's back, from the top of the screen.
  var heading: (top: Double, height: Double) {
    let top = layout.origin.y + layout.top
    return (top, cardTop - top)
  }

  /// Beside the page once it's in the corner.
  var headingLeading: Double { sides + Self.cornerScale * size.width + 16 }
  var headingInCorner: (top: Double, height: Double) {
    (cornerTop, Self.cornerScale * size.height)
  }

  var sides: Double { layout.origin.x + 20 }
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

/// What the page uncovers beside it and over it as it steps back.
private struct Surroundings: View {
  let reader: ReaderController
  let save: Save
  let library: LibraryModel
  let backdrop: Backdrop
  let back: Double
  let corner: Double
  let openSave: (String) -> Void
  /// Those next to it in the Queue, if that's where it is.
  @State private var before: Save?
  @State private var after: Save?

  var body: some View {
    ZStack(alignment: .topLeading) {
      Group {
        if let before { neighbour(before, side: -1) }
        if let after { neighbour(after, side: 1) }
      }
      .opacity(1 - 2 * corner)
      .accessibilityHidden(corner > 0.5)
      if corner < 0.5 {
        heading
          .frame(maxWidth: .infinity).frame(height: backdrop.heading.height)
          .padding(.horizontal, backdrop.sides)
          .offset(y: backdrop.heading.top)
          .opacity((1.8 * back - 0.8) * (1 - 3 * corner))
      } else {
        cornerHeading
          .frame(height: backdrop.headingInCorner.height)
          .padding(.leading, backdrop.headingLeading).padding(.trailing, backdrop.sides)
          .offset(y: backdrop.headingInCorner.top)
          .opacity(2 * corner - 1)
      }
    }
    .frame(width: backdrop.size.width, height: backdrop.size.height, alignment: .topLeading)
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

  private var cornerHeading: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(save.displayTitle).font(.system(.title3, design: .serif, weight: .bold))
        .lineLimit(2).accessibilityAddTraits(.isHeader)
      Group {
        if let byline = save.byline { Text(byline) }
        TimeLeft(reader: reader, save: save)
      }
      .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
    }
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }

  private func neighbour(_ save: Save, side: Double) -> some View {
    let size = backdrop.size
    let place = backdrop.besideOffset(back: back)
    return Button {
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
      .background(
        Color(.page), in: .rect(cornerRadius: backdrop.layout.cornerRadius, style: .continuous)
      )
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .opacity(0.8)
    .scaleEffect(backdrop.scale(back: back, corner: 0))
    .offset(x: side * place.width, y: place.height)
    .accessibilityHint(side < 0 ? "Before this in the Queue" : "Next in the Queue")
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
  /// What the page lies on, and what's on that.
  static let ground = UIColor(0xD5E4EF, dark: 0x0C1A25)
  static let chip = UIColor(0xFFFFFF, dark: 0x24313C)
  static let groundLine = UIColor(0xB9CDDB, dark: 0x223542)
  /// A highlighted passage (`--gold` in reader.css, on the page), and a note on one.
  static let passage = UIColor(0xFBE7A0, dark: 0x5F5019)
  static let note = UIColor(0x735A14, dark: 0xE0C270)
  static let onAccent = UIColor(0xFFFFFF, dark: 0x06243F)
  fileprivate static let tick = UIColor(0xE2B100, dark: 0xE3B94A)
}
