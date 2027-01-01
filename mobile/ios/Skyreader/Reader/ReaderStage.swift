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
  /// Nil for a post, which has nowhere to be thrown.
  let archive: (() -> Void)?
  let putAway: () -> Void
  let desk: DeskAround
  /// Where to go on to from the end of the text.
  var next: AnyView? = nil
  /// On its way to or from its place on Home.
  let isMoving: Bool
  let page: Page

  @GestureState private var isHeld = false
  @GestureState private var isPinched = false
  @State private var panel = GroundPanel.all
  @State private var touch = GroundTouch()
  /// Which way the finger on the strip or the small page set off.
  @State private var way: Axis?
  @Environment(\.colorScheme) private var colorScheme
  /// How much of the screen the keyboard has.
  @State private var keyboard = 0.0

  var body: some View {
    GeometryReader { screen in
      let size = screen.size
      let backdrop = Backdrop(size: size, layout: layout)
      Stepped(back: step.amount, lift: isLifted ? 1 : 0, along: step.along) { back, lifted, along in
        // One movement: what it was lifted by goes as it steps back.
        let lift = lifted * (1 - min(1, max(0, back)))
        let corner = max(0, back - 1)
        ZStack(alignment: .top) {
          Color(.ground)
          if step.isOut || back > 0 || along != 0, let save {
            Group {
              cardsBeside(backdrop, back: min(1, back), lift: lift, along: along)
                .opacity(step.isComingIn ? 0 : 1 - 2 * corner)
                .animation(.easeOut(duration: 0.2), value: step.isComingIn)
                .accessibilityHidden(step.stop != .back || step.isPicking)
              Heading(
                reader: reader, save: save, backdrop: backdrop, back: min(1, back), corner: corner
              )
              .opacity(1 - 2 * abs(along))
              Ground(
                reader: reader, step: step, save: save, library: library, panel: $panel,
                touch: touch, backdrop: backdrop, corner: corner, keyboard: keyboard,
                desk: desk, archive: archive
              )
              .id(desk.open)
              .frame(height: size.height - backdrop.groundTop(1))
              .simultaneousGesture(groundPull)
              .offset(y: backdrop.groundTop(corner))
              .opacity(1.8 * back - 0.8)
            }
            .accessibilityElement(children: .contain)
            .accessibilityAction(.escape) { goBack() }
            .accessibilityHidden(step.isPicking)
            .allowsHitTesting(step.stop != .reading && !step.isLeaving)
          }
          card(backdrop, back: back, lift: lift, along: along)
          if hasPin {
            // Once the page has got there.
            pin(backdrop).transition(
              .asymmetric(
                insertion: .opacity.animation(.easeOut(duration: 0.2).delay(0.3)),
                removal: .opacity.animation(.easeOut(duration: 0.1))))
          }
          if isLifted, let save {
            underIt(save)
              .buttonStyle(.plain)
              .dynamicTypeSize(...DynamicTypeSize.accessibility1)
              .padding(.horizontal, layout.origin.x + 8)
              .frame(maxWidth: .infinity)
              .frame(height: PageLayout.stripHeight)
              .overlay(alignment: .bottom) {
                if desk.count > 1, !desk.isOfPosts, !reader.folded.isOpen {
                  DeskDots(desk: desk).offset(y: 5)
                }
              }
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
          if step.isPicking {
            // Up to the edge of the page, which moved over for it.
            DeskPicker(
              library: library, there: desk.pieces, layout: layout, keyboard: keyboard,
              leading: 46, choose: desk.choose
            ) {
              step.slideBack()
            }
            .frame(width: size.width, height: size.height, alignment: .trailing)
            .transition(.opacity.combined(with: .scale(scale: 0.8, anchor: .trailing)))
          }
        }
        .animation(.easeOut(duration: 0.25), value: step.isPicking)
        .frame(width: size.width, height: size.height)
      }
      .onChange(of: size.height, initial: true) { step.reach = size.height * 0.4 }
    }
    .overlay(alignment: .bottom) { atEnd }
    .ignoresSafeArea()
    .task(id: ObjectIdentifier(reader)) { reader.discussion?.findCount() }
    // The next one along may have none.
    .onChange(of: reader.discussion == nil) {
      if reader.discussion == nil, panel == .discussion { panel = .all }
    }
    // So that it's there when it's opened.
    .onChange(of: endsInDiscussion) { if endsInDiscussion { reader.discussion?.open() } }
    .onChange(of: step.isOut) { if step.isOut { reader.send(.marks) } }
    .onChange(of: reader.rkey) { if step.isOut { reader.send(.marks) } }
    .onChange(of: reader.isDrawn) { if step.isOut { reader.send(.marks) } }
    // Once it's still. A swipe may take it off to the side next.
    .task(id: [step.stop.rawValue, reader.isDrawn ? 1 : 0, reader.rkey.hashValue]) {
      guard step.stop == .back else { return }
      try? await Task.sleep(for: .seconds(0.6))
      if !Task.isCancelled { reader.takePicture() }
    }
    .onChange(of: reader.settings) { if step.isOut { reader.send(.marks) } }
    // Only Appearance has room beneath a page that isn't in the corner.
    .onChange(of: step.stop) {
      if step.stop == .reading || (step.stop == .back && panel != .appearance) { panel = .all }
    }
    // One cut short doesn't say that it ended.
    .onChange(of: isHeld || isPinched) {
      guard !isHeld, !isPinched else { return }
      way = nil
      step.rest(at: step.stop)
      if step.isPicking { step.openPicker() } else { step.slideBack() }
      Task { touch.letGo() }
    }
    .onReceive(
      NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)
    ) {
      let frame = $0.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
      keyboard = max(0, layout.height - (frame?.minY ?? .infinity))
    }
    .sensoryFeedback(.impact(weight: .light), trigger: step.stop)
    .modifier(PublicSheets(reader: reader, save: save, library: library))
  }

  // MARK: At the end of the text

  private var isAtEnd: Bool {
    reader.isAtEnd && isLifted && !step.isOut && step.along == 0 && !reader.folded.isOpen
      && !isMoving
  }

  /// Not in the place of the way back to where the reader was.
  private var isFree: Bool { isAtEnd && reader.earlierPlace == nil }

  private var endsInDiscussion: Bool { isFree && reader.discussion?.count ?? 0 > 0 }

  @ViewBuilder private var atEnd: some View {
    if isAtEnd {
      HStack(spacing: 10) {
        if isFree, reader.post == nil, let save, let archive {
          Button(action: archive) {
            HStack(spacing: 8) {
              Image(systemName: save.isArchived ? "tray.and.arrow.up" : "checkmark")
                .font(.body.weight(.semibold))
              Text(save.isArchived ? "Put back" : "Done").font(.subheadline.weight(.semibold))
            }
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 20).frame(minHeight: 52)
            .foregroundStyle(save.isArchived ? Color.primary : Color(.onAccent))
            .background { if !save.isArchived { Capsule().fill(Color.accentColor) } }
            .contentShape(.capsule)
          }
          .floats(in: .capsule)
          .accessibilityLabel(save.isArchived ? "Put back in the Queue" : "Done with this")
          .accessibilityIdentifier("end-done")
          ComeBackMenu(save: save, library: library)
        }
        if endsInDiscussion, let discussion = reader.discussion {
          Button {
            panel = .discussion
            step.rest(at: .corner)
          } label: {
            HStack(spacing: 8) {
              Image(systemName: "bubble.left.and.bubble.right").font(.body.weight(.medium))
              if next == nil, reader.post != nil {
                Text("Discussion").font(.subheadline.weight(.semibold))
              }
              Text(discussion.tally).font(.subheadline).monospacedDigit()
                .foregroundStyle(.secondary)
            }
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 18).frame(minHeight: 52).contentShape(.capsule)
          }
          .floats(in: .capsule)
          .accessibilityLabel("Discussion")
          .accessibilityValue(discussion.summary ?? "")
          .accessibilityIdentifier("end-discussion")
        }
        next
      }
      .buttonStyle(.plain)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .padding(.horizontal, layout.origin.x + 28)
      .padding(.bottom, layout.bottom + PageLayout.stripHeight + 14)
      .transition(.opacity)
    }
  }

  private func goBack() {
    if step.isPicking {
      step.slideBack()
    } else if panel != .all {
      panel = .all
    } else {
      step.rest(at: step.stop == .corner ? .back : .reading)
    }
  }

  // MARK: The Desk

  private func hasCard(_ side: Int) -> Bool { (side > 0 ? desk.after : desk.before) != nil }

  /// To the card on that side, or to find one for the empty place there.
  private func go(_ side: Int, toRead: Bool = false) {
    if hasCard(side) {
      step.slide(to: side) {
        desk.go(side)
        if toRead { step.rest(at: .reading) }
      }
    } else if side > 0, desk.hasEmptyPlace {
      step.openPicker()
    } else {
      step.slideBack()
    }
  }

  /// Along the Desk with a finger. `width` is from one card to the next.
  private func slide(_ value: DragGesture.Value, by width: Double) {
    if step.isPicking { return step.slide(by: 1 - max(0, value.translation.width) / width) }
    let along = -value.translation.width / width
    let side = along > 0 ? 1 : -1
    let gives = hasCard(side) ? 1 : side > 0 && desk.hasEmptyPlace ? 0.6 : 0.2
    step.slide(by: min(1, max(-1, along * gives)))
  }

  private func letGoAlong(_ value: DragGesture.Value, by width: Double) {
    let along = -value.predictedEndTranslation.width / width
    if step.isPicking {
      if along < -0.3 { step.slideBack() } else { step.openPicker() }
    } else if abs(along) > 0.45 {
      go(along > 0 ? 1 : -1)
    } else {
      step.slideBack()
    }
  }

  private var hasPin: Bool {
    step.stop == .back && !desk.isOfPosts && !step.isMovingAlong && !step.isComingIn
      && !step.isPicking && !step.isLeaving
  }

  /// Over the foot of the small page, as on Home.
  @ViewBuilder private func pin(_ backdrop: Backdrop) -> some View {
    if let save = desk.opened {
      let isPinned = desk.isOpenKept
      PinButton(save: save, isPinned: isPinned) { desk.keep(!isPinned) }
        .accessibilityAction(.escape) { goBack() }
        .accessibilityIdentifier("desk-pin")
        // A finger that starts on it moves the page, as anywhere else on it. It's only seen while
        // the page is at rest, so it needn't move along.
        .highPriorityGesture(flick(by: 0.6 * backdrop.size.width))
        .opacity(isHeld || isPinched || touch.pull == true ? 0 : 1)
        .padding(10)
        .frame(
          width: backdrop.scale(back: 1, corner: 0) * backdrop.size.width,
          height: backdrop.cardBottom, alignment: .bottomTrailing)
    }
  }

  private func cardsBeside(
    _ backdrop: Backdrop, back: Double, lift: Double, along: Double
  ) -> some View {
    let place = backdrop.besideOffset(back: back)
    return ZStack {
      ForEach([-1, 1], id: \.self) { side in
        let save = side > 0 ? desk.after : desk.before
        Button {
          go(side, toRead: true)
        } label: {
          Group {
            if let save {
              PieceFace(save: save, picture: picture(of: save), layout: layout)
                .overlay {
                  if lift > 0 { ring(lift) }
                }
                .clipShape(
                  .rect(
                    cornerRadius: layout.cornerRadius * min(1, max(0, 3 * back)),
                    style: .continuous))
            } else if side > 0, desk.hasEmptyPlace {
              EmptyPlace(cornerRadius: layout.cornerRadius).opacity(back)
            }
          }
          .frame(width: backdrop.size.width, height: backdrop.size.height)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(save == nil && !(side > 0 && desk.hasEmptyPlace))
        .accessibilityHidden(save == nil && !(side > 0 && desk.hasEmptyPlace))
        .accessibilityLabel(save?.displayTitle ?? "Find something to read")
        .accessibilityValue(save.map(desk.isLoose) == true ? "Not pinned" : "")
        .accessibilityHint(save == nil || desk.isOfPosts ? "" : "On your Desk")
        .accessibilityIdentifier(side > 0 ? "desk-after" : "desk-before")
        .scaleEffect(backdrop.scale(back: back, corner: 0))
        // Straight by the time it's in the middle, to be read.
        .rotationEffect(
          .degrees(
            save.map(desk.isLoose) == true
              ? Desk.tilt * back * min(1, abs(Double(side) - along)) : 0)
        )
        .offset(x: (Double(side) - along) * place.width, y: place.height)
      }
    }
  }

  private func picture(of save: Save) -> UIImage? {
    desk.picture(save.rkey).flatMap(shown)
  }

  /// If it's how the page would look now.
  private func shown(_ picture: PagePicture) -> UIImage? {
    guard picture.settings == reader.settings,
      picture.isDark == (colorScheme == .dark),
      // Not from before the phone was turned.
      abs(picture.image.size.width - (layout.width - 2 * layout.origin.x)) < 1
    else { return nil }
    return picture.image
  }

  private func ring(_ lift: Double) -> some View {
    Ring(card: layout.lifted(by: lift), cornerRadius: layout.cornerRadius * min(1, lift))
      .fill(
        Color(.ground).shadow(.inner(color: .black.opacity(0.22 * lift), radius: 12, y: 4)),
        style: FillStyle(eoFill: true)
      )
      .allowsHitTesting(false).accessibilityHidden(true)
  }

  private func card(
    _ backdrop: Backdrop, back: Double, lift: Double, along: Double
  ) -> some View {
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
        if let save, reader.isCovered {
          let isWaiting = !reader.isDrawn && [.loading, .ready].contains(reader.text)
          PieceFace(
            save: desk.opened ?? save, picture: reader.cover.flatMap(shown), layout: layout
          )
          // A post's text comes from the server.
          .overlay { if reader.post != nil, isWaiting { LateSpinner() } }
          .opacity(isWaiting ? 1 : 0).animation(.easeOut(duration: 0.2), value: isWaiting)
          .allowsHitTesting(false).accessibilityHidden(true)
        }
        progress(back: back, lift: lift)
          // The next one's starts where that is, rather than running back from the last's.
          .id(ObjectIdentifier(reader))
        if lift > 0 { ring(lift) }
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
      .offset(
        x: -along * backdrop.besideOffset(back: min(1, back)).width * (1 - away), y: -step.raised)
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

  @ViewBuilder private func underIt(_ save: Save) -> some View {
    if reader.folded.isOpen {
      FoldedStrip(reader: reader)
    } else if let post = reader.post {
      PostStrip(opened: post) { step.rest(at: .back) }.accessibilityActions { deskActions }
    } else if let listening = reader.listening {
      ListeningStrip(listening: listening, stop: reader.stopListening) { step.rest(at: .back) }
        .accessibilityActions { deskActions }
    } else {
      strip(save)
    }
  }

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
      .accessibilityActions { deskActions }
      let count = reader.highlightCount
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
      Button(action: { archive?() }) {
        Image(systemName: save.isArchived ? "tray.and.arrow.up" : "checkmark")
          .font(.title3.weight(.medium))
          .frame(width: 56, height: 48).contentShape(.rect)
      }
      .finishes(save)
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
        if way == nil {
          way = setsOff($0)
          if way == .horizontal { reader.takePicture() }
        }
        if way == .horizontal { return slide($0, by: 1.08 * layout.width) }
        let up = -$0.translation.height
        if step.isOut || up > 0 {
          step.pull(by: up)
        } else if up < -14 {
          putAway()
        }
      }
      .onEnded {
        if way == .horizontal { return letGoAlong($0, by: 1.08 * layout.width) }
        step.letGo(
          after: -$0.translation.height, towards: -$0.predictedEndTranslation.height)
      }
  }

  private func setsOff(_ value: DragGesture.Value) -> Axis {
    abs(value.translation.width) > abs(value.translation.height) ? .horizontal : .vertical
  }

  /// Along the Desk without a swipe.
  @ViewBuilder private var deskActions: some View {
    if desk.isOfPosts {
      if let after = desk.after { Button("Next, \(after.displayTitle)") { go(1) } }
      if let before = desk.before {
        Button("Before this, \(before.displayTitle)") { go(-1) }
      }
    } else if let after = desk.after {
      Button("Next on your Desk, \(after.displayTitle)") { go(1) }
    } else if desk.hasEmptyPlace {
      Button("Find something to read") { go(1) }
    }
    if !desk.isOfPosts, let before = desk.before {
      Button("Before this on your Desk, \(before.displayTitle)") { go(-1) }
    }
  }

  // MARK: Stepped back

  /// Over the page while it's small: a tap reads on, and a flick up says it's done.
  private func lid(_ size: CGSize) -> some View {
    Color.clear.contentShape(.rect)
      .onTapGesture { readOn() }
      .gesture(flick(by: 0.6 * size.width))
      .simultaneousGesture(spread)
      .accessibilityElement()
      .accessibilityLabel("Read on")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { readOn() }
      .accessibilityActions {
        deskActions
        if let archive {
          Button(isArchived ? "Put back in the Queue" : "Done with this", action: archive)
        }
      }
      .accessibilityAction(.escape) { goBack() }
      .accessibilityIdentifier("read-on")
  }

  private func readOn() { if step.isPicking { step.slideBack() } else { step.rest(at: .reading) } }

  private var isArchived: Bool { save?.isArchived ?? true }

  private func flick(by width: Double) -> some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($isHeld) { _, isHeld, _ in isHeld = true }
      .onChanged {
        guard !isPinched else { return }
        if way == nil { way = step.stop == .back ? setsOff($0) : .vertical }
        if way == .horizontal { return slide($0, by: width) }
        if step.isPicking { return }
        let up = -$0.translation.height
        if step.stop == .corner {
          step.move(to: 2 + min(0, max(-1, up / step.reach)))
        } else if up > 0 {
          // One that's archived has nowhere to be thrown.
          step.raise(by: isArchived || archive == nil ? up * 0.15 : up)
        } else {
          step.raise(by: 0)
          step.move(to: 1 + up / step.reach)
        }
      }
      .onEnded {
        guard !isPinched else { return }
        if way == .horizontal { return letGoAlong($0, by: width) }
        if step.isPicking { return }
        let up = -$0.translation.height
        let end = -$0.predictedEndTranslation.height
        if step.stop == .corner {
          step.rest(at: end > -0.3 * step.reach ? .corner : .back)
        } else if up > 30, end > 160, !isArchived, step.hasSettled, let archive {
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

  /// The foot of the page once it's back, from the top of the screen.
  var cardBottom: Double { cardTop + backScale * size.height }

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
struct Ring: Shape {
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

/// Only for what takes long enough to say so.
private struct LateSpinner: View {
  @State private var isLate = false

  var body: some View {
    ZStack { if isLate { ProgressView() } }
      .task {
        try? await Task.sleep(for: .seconds(0.6))
        isLate = true
      }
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

/// "Come back to this" at the end of a text, in as few words as there's room for.
private struct ComeBackMenu: View {
  let save: Save
  let library: LibraryModel
  @State private var isPickingDay = false

  var body: some View {
    Menu {
      Button("In 2 weeks") { comeBack(ComeBack.twoWeeks.date()) }
      Button("In a month") { comeBack(ComeBack.month.date()) }
      Button("In 3 months") { comeBack(ComeBack.threeMonths.date()) }
      Button("Pick a day…") { isPickingDay = true }
      if save.resurfaceAt != nil {
        Divider()
        Button("Don’t bring it back") { comeBack(nil) }
      }
    } label: {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) {
          icon
          Text(title).font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize()
        }
        .padding(.horizontal, 18)
        icon.frame(width: 52)
      }
      .frame(minHeight: 52).contentShape(.capsule)
    }
    .floats(in: .capsule)
    .accessibilityLabel(title)
    .accessibilityIdentifier("end-come-back")
    .sheet(isPresented: $isPickingDay) { DayPicker { comeBack($0) } }
  }

  private var icon: some View {
    Image(systemName: save.resurfaceAt == nil ? "clock" : "clock.fill")
      .font(.body.weight(.medium))
  }

  /// Said by the button itself: a message would be over it, and over Done beside it.
  private func comeBack(_ day: Date?) {
    library.perform(.resurface(save: save.rkey, at: day?.milliseconds))
  }

  private var title: String {
    guard let time = save.resurfaceAt else { return "Come back to this" }
    let day = Date(timeIntervalSince1970: time / 1000)
    guard day > .now else { return "Come back to this" }
    return "Comes back " + day.formatted(.dateTime.day().month())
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

/// What it is, over the page once it has stepped back, or beside it in the corner.
private struct Heading: View {
  let reader: ReaderController
  let save: Save
  let backdrop: Backdrop
  let back: Double
  let corner: Double

  var body: some View {
    ZStack(alignment: .topLeading) {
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
  }

  private var heading: some View {
    VStack(spacing: 2) {
      Text(save.displayTitle).font(.headline).accessibilityAddTraits(.isHeader)
      HStack(spacing: 0) {
        if let post = reader.post {
          Text(post.byline)
        } else {
          TimeLeft(reader: reader, save: save)
        }
        let count = reader.post == nil ? reader.highlightCount : 0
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
}

extension View {
  /// A list on the ground, as the pages around it are. Its rows need `Color(.chip)`.
  func onGround() -> some View {
    scrollContentBackground(.hidden).background(Color(.ground))
  }
}

extension Font {
  /// The reader's own notes, in the hand the web app sets them in. It's small for its size.
  static func hand(_ style: TextStyle = .callout) -> Font {
    .custom("Kalam-Regular", size: style == .callout ? 18 : 17, relativeTo: style)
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
  /// Words straight on the ground that aren't the first to be read. The system's grey is too faint.
  static let groundDim = UIColor(0x47606F, dark: 0x9FB3C1)
  static let groundLine = UIColor(0xB9CDDB, dark: 0x223542)
  /// A highlighted passage (`--gold` in reader.css, on the page), and a note on one.
  static let passage = UIColor(0xFBE7A0, dark: 0x5F5019)
  static let note = UIColor(0x735A14, dark: 0xE0C270)
  static let onAccent = UIColor(0xFFFFFF, dark: 0x06243F)
  static let tick = UIColor(0xE2B100, dark: 0xE3B94A)
}
