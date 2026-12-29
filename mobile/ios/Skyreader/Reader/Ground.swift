import SkyreaderKit
import SwiftUI

/// What the ground under the page shows.
enum GroundPanel { case all, appearance, collections, tags, share, discussion }

/// A finger on the ground, which may be moving it rather than pressing what's on it.
@MainActor @Observable
final class GroundTouch {
  /// Whether it's moving the ground. Nil until it has gone far enough to tell.
  var pull: Bool?
  @ObservationIgnored var isListAtTop = true
  @ObservationIgnored private var letGoAt = ContinuousClock.now

  func letGo() {
    if pull == true { letGoAt = .now }
    pull = nil
  }

  /// The ground moves with the finger, so the same button is still under it at the end.
  var isPress: Bool { pull != true && ContinuousClock.now - letGoAt > .seconds(0.1) }
}

/// Everything there is to do with a save, or with a post, which most of it saves first, on the ground its page has uncovered: what's
/// wanted most once the page has stepped back, and the rest once it's in the corner.
struct Ground: View {
  let reader: ReaderController
  let step: StepBack
  let save: Save
  let library: LibraryModel
  @Binding var panel: GroundPanel
  let touch: GroundTouch
  let backdrop: Backdrop
  /// How far the page is into the corner, 0 to 1.
  let corner: Double
  let keyboard: Double
  let desk: DeskAround
  /// Nil for a post.
  let archive: (() -> Void)?
  /// Where the page was when a panel was opened, to go back there.
  @State private var openedFrom = StepBack.Stop.back
  @State private var sheet: Sheet?
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  private enum Sheet: Identifiable {
    case details, day
    var id: Self { self }
  }

  private var isUp: Bool { step.stop == .corner }

  private func perform(_ change: Change) {
    if let post = reader.post {
      library.perform(change, to: post.post, from: post.site)
    } else {
      library.perform(change)
    }
  }

  var body: some View {
    ZStack(alignment: .top) {
      switch panel {
      case .all: list { everything }.transition(.opacity)
      case .appearance:
        VStack(spacing: 0) {
          title("Appearance")
          list { AppearanceChoices(reader: reader).padding(.horizontal, backdrop.sides) }
        }
        .transition(.opacity)
      case .collections:
        CollectionPicker(
          save: save, library: library, sides: backdrop.sides, perform: perform
        ) {
          title("Collections")
        } list: { rows in
          list { rows }
        }
        .transition(.opacity)
      case .tags:
        TagPicker(save: save, library: library, sides: backdrop.sides, perform: perform) {
          title("Tags")
        } list: { rows in
          list { rows }
        }
        .transition(.opacity)
      case .discussion:
        if let discussion = reader.discussion {
          VStack(spacing: 0) {
            title("Discussion")
            list {
              DiscussionList(discussion: discussion, sides: backdrop.sides) {
                reader.webPage = WebPage(url: $0)
              }
            }
          }
          .transition(.opacity)
        }
      case .share:
        VStack(spacing: 0) {
          title("Share")
          list {
            SharePanel(reader: reader, save: save, library: library)
              .padding(.horizontal, backdrop.sides)
          }
        }
        .transition(.opacity)
      }
    }
    // Opened from the text, that's where Back goes.
    .onAppear { if panel == .discussion { openedFrom = .reading } }
    .animation(reducesMotion ? nil : .easeOut(duration: 0.2), value: panel)
    .frame(maxWidth: 600, maxHeight: .infinity, alignment: .top)
    .frame(maxWidth: .infinity)
    .contentShape(.rect)
    .buttonStyle(GroundButtonStyle(touch: touch))
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .sensoryFeedback(.selection, trigger: save.collections)
    .sensoryFeedback(.selection, trigger: save.tags)
    .sheet(item: $sheet) {
      switch $0 {
      case .details:
        DetailsEditor(save: save) {
          library.perform(.edit(save: save.rkey, $0))
          // Its title is set over the text.
          reader.redraw()
        }
      case .day:
        DayPicker { perform(.resurface(save: save.rkey, at: $0.milliseconds)) }
      }
    }
  }

  private func list(@ViewBuilder _ rows: () -> some View) -> some View {
    let rows = rows()
    return ScrollViewReader { scroll in
      ScrollView {
        rows.frame(maxWidth: .infinity, alignment: .leading)
          .id("rows")
          .padding(.top, 4)
          .padding(.bottom, max(backdrop.layout.bottom, keyboard) + 16)
          .background {
            GeometryReader { rows in
              Color.clear.onChange(of: rows.frame(in: .named("ground")).minY >= -1, initial: true) {
                touch.isListAtTop = $1
              }
            }
          }
      }
      .coordinateSpace(.named("ground"))
      .scrollIndicators(.hidden)
      .scrollDisabled(!isUp || touch.pull == true)
      .scrollDismissesKeyboard(.interactively)
      // What's wanted most is at the top, and it can't be scrolled there.
      .onChange(of: isUp) { if !isUp { scroll.scrollTo("rows", anchor: .top) } }
    }
  }

  private func title(_ title: LocalizedStringKey) -> some View {
    HStack(spacing: 0) {
      Button {
        panel = .all
        step.rest(at: openedFrom)
      } label: {
        Image(systemName: "chevron.left").font(.body.weight(.semibold))
          .frame(width: 44, height: 44).contentShape(.rect)
      }
      .accessibilityLabel("Back")
      .accessibilityIdentifier("ground-back")
      Text(title).font(.headline).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
    }
    .padding(.leading, backdrop.sides - 14)
  }

  private func open(_ panel: GroundPanel, at stop: StepBack.Stop = .corner) {
    openedFrom = step.stop
    self.panel = panel
    step.rest(at: stop)
  }

  private func fold(to kind: FoldedText.Kind) {
    reader.fold(to: kind)
    step.rest(at: .reading)
  }

  // MARK: What's there first

  private var everything: some View {
    VStack(spacing: 12) {
      CollectionChips(save: save, library: library, sides: backdrop.sides, perform: perform) {
        open(.collections)
      }
      actions.padding(.horizontal, backdrop.sides - 6)
      rest.padding(.horizontal, backdrop.sides)
        .opacity(1.6 * corner - 0.6)
        .allowsHitTesting(isUp)
        .accessibilityHidden(!isUp)
        .overlay(alignment: .top) {
          if let hint, backdrop.size.height - backdrop.groundTop(0) > 220 {
            Text(hint)
              .font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
              .padding(.horizontal, backdrop.sides)
              .opacity(1 - 4 * corner)
              .accessibilityHidden(true)
          }
        }
    }
  }

  private var hint: LocalizedStringKey? {
    if desk.isOfPosts {
      return desk.count > 1
        ? "Swipe for the site’s others, tap to read on" : "Tap the page to read on"
    }
    if save.isArchived { return nil }
    return desk.count > 1
      ? "Swipe across your Desk, flick up to archive"
      : "Flick the page up to archive it, tap it to read on"
  }

  private var highlights: some View {
    let count = reader.highlightCount
    return Button {
      fold(to: .highlights)
    } label: {
      GroundAction("Highlights", icon: "highlighter")
        .overlay(alignment: .top) {
          if count > 0 {
            Text(count, format: .number).font(.caption2.weight(.semibold)).monospacedDigit()
              .padding(.horizontal, 6).frame(minWidth: 21, minHeight: 21)
              .background(Color(.passage), in: .capsule)
              .offset(x: 22, y: -3)
          }
        }
    }
    .accessibilityLabel("Highlights")
    .accessibilityValue(Text(count, format: .number))
  }

  private func queue(_ post: OpenedPost) -> some View {
    let isInQueue = post.feeds.isInQueue(post.post)
    return Button {
      post.feeds.toggleQueue(post.post, from: post.site, prompts)
    } label: {
      GroundAction(
        isInQueue ? "Saved" : "Save", icon: isInQueue ? "tray.full.fill" : "tray.and.arrow.down")
    }
    .accessibilityLabel(isInQueue ? "Take out of Queue" : "Save to Queue")
  }

  private var actions: some View {
    HStack(alignment: .top, spacing: 4) {
      if let post = reader.post { queue(post) } else { highlights }
      Button {
        // On its side, a phone has no room for it there.
        let hasRoom = backdrop.size.height - backdrop.groundTop(0) > 190
        open(.appearance, at: hasRoom ? .back : .corner)
      } label: {
        GroundAction("Appearance") {
          Text(verbatim: "Aa").font(.system(size: 19, weight: .semibold, design: .serif))
        }
      }
      if reader.post == nil {
        Button {
          reader.listen()
          step.rest(at: .reading)
        } label: {
          GroundAction("Listen", icon: "headphones")
        }
        .disabled(!reader.isDrawn)
      }
      if save.kind == .pdf {
        // Share is with the rest, then: there isn't room for both.
        Button {
          reader.showOriginal()
        } label: {
          GroundAction("Original", icon: "doc.richtext")
        }
        .accessibilityHint("Shows the pages as printed")
      } else if save.webURL != nil {
        Button {
          open(.share)
        } label: {
          GroundAction("Share", icon: "square.and.arrow.up")
        }
      }
      if let archive {
        Button(action: archive) {
          GroundAction(
            save.isArchived ? "Move to Inbox" : "Archive",
            icon: save.isArchived ? "tray.and.arrow.up" : "archivebox")
        }
      }
      Button {
        step.rest(at: isUp ? .back : .corner)
      } label: {
        GroundAction(isUp ? "Less" : "More", icon: isUp ? "chevron.down" : "ellipsis")
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }

  // MARK: The rest

  private var rest: some View {
    VStack(spacing: 0) {
      GroundRow(
        "Tags", icon: "tag",
        detail: save.tags.isEmpty ? nil : save.tags.joined(separator: ", ")
      ) { open(.tags) }
      GroundRow(
        "Keep on your Shelf", icon: "books.vertical",
        detail: save.shelved && !save.collections.isEmpty
          ? "Off takes it out of its collections too" : nil
      ) {
        perform(.shelve(save: save.rkey, !save.shelved))
      } trailing: {
        // Its look only: the whole row is the switch.
        Toggle("", isOn: .constant(save.shelved)).labelsHidden().allowsHitTesting(false)
          .accessibilityHidden(true)
      }
      .accessibilityAddTraits(.isToggle)
      .accessibilityValue(save.shelved ? "On" : "Off")
      if !desk.isOfPosts {
        let isKept = desk.isOpenKept
        GroundRow(
          "Keep on your Desk", icon: isKept ? "pin.fill" : "pin",
          detail: "Or the next one you open takes its place"
        ) {
          desk.keep(!isKept)
        } trailing: {
          Toggle("", isOn: .constant(isKept)).labelsHidden().allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .accessibilityAddTraits(.isToggle)
        .accessibilityValue(isKept ? "On" : "Off")
        .accessibilityIdentifier("desk")
      }
      ComeBackRow(save: save, perform: perform) { sheet = .day }
      if !desk.isOfPosts {
        if reader.headingCount > 0 {
          GroundRow("Contents", icon: "list.bullet") { fold(to: .contents) }
        }
        GroundRow("Edit details", icon: "pencil") { sheet = .details }
      }
      if save.kind == .pdf, save.webURL != nil {
        GroundRow("Share", icon: "square.and.arrow.up") { open(.share) }
      }
      if let discussion = reader.discussion {
        GroundRow(
          "Discussion", icon: "bubble.left.and.bubble.right", detail: discussion.summary
        ) { open(.discussion) }
        .accessibilityIdentifier("discussion")
      }
      if let url = save.webURL {
        GroundRow("Open web page", icon: "globe") { reader.webPage = WebPage(url: url) }
      }
      if !desk.isOfPosts {
        GroundRow("Delete", icon: "trash") { prompts.deleting = save }.foregroundStyle(.red)
      }
    }
  }
}

/// Only for a finger that stayed where it was.
private struct GroundButtonStyle: PrimitiveButtonStyle {
  let touch: GroundTouch

  func makeBody(configuration: Configuration) -> some View {
    Button(role: configuration.role) {
      if touch.isPress { configuration.trigger() }
    } label: {
      configuration.label
    }
    .buttonStyle(.plain)
  }
}

private struct GroundAction<Icon: View>: View {
  let title: LocalizedStringKey
  let icon: Icon

  init(_ title: LocalizedStringKey, @ViewBuilder icon: () -> Icon) {
    self.title = title
    self.icon = icon()
  }

  var body: some View {
    VStack(spacing: 6) {
      // Six of them fit a narrow screen a little smaller.
      icon.frame(maxWidth: 54, maxHeight: 54).aspectRatio(1, contentMode: .fit)
        .background(Color(.chip), in: .circle)
        .accessibilityHidden(true)
      Text(title).font(.caption).lineLimit(1).minimumScaleFactor(0.8)
    }
    .frame(maxWidth: .infinity)
    .contentShape(.rect)
  }
}

extension GroundAction where Icon == AnyView {
  init(_ title: LocalizedStringKey, icon: String) {
    self.init(title) { AnyView(Image(systemName: icon).font(.title3)) }
  }
}

struct GroundRow<Trailing: View>: View {
  let title: LocalizedStringKey
  let icon: String
  let detail: String?
  let action: () -> Void
  let trailing: Trailing

  init(
    _ title: LocalizedStringKey, icon: String, detail: String? = nil,
    _ action: @escaping () -> Void, @ViewBuilder trailing: () -> Trailing = { EmptyView() }
  ) {
    self.title = title
    self.icon = icon
    self.detail = detail
    self.action = action
    self.trailing = trailing()
  }

  var body: some View {
    Button(action: action) {
      GroundRowLabel(title: title, icon: icon, detail: detail, trailing: trailing)
    }
    .overlay(alignment: .top) { Color(.groundLine).frame(height: 1) }
  }
}

struct GroundRowLabel<Trailing: View>: View {
  let title: LocalizedStringKey
  let icon: String
  var detail: String?
  let trailing: Trailing

  var body: some View {
    HStack(spacing: 14) {
      Image(systemName: icon).font(.body.weight(.medium)).frame(width: 26)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(title)
        if let detail {
          Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
      trailing
    }
    .padding(.vertical, 7).frame(minHeight: 52).contentShape(.rect)
  }
}

/// "Come back to this": the save is brought up again on a day the reader picks.
private struct ComeBackRow: View {
  let save: Save
  let perform: (Change) -> Void
  let pickDay: () -> Void
  @State private var isOpen = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroundRow("Come back to this", icon: "clock", detail: detail) { isOpen.toggle() }
        .accessibilityHint(isOpen ? "Hides the times" : "Shows when it could be")
      if isOpen {
        LeadingRows(spacing: 8) {
          chip("In 2 weeks", .twoWeeks)
          chip("In a month", .month)
          chip("In 3 months", .threeMonths)
          Button(action: pickDay) { Text("Pick a day").chip(isOn: false) }
          if save.resurfaceAt != nil {
            Button {
              perform(.resurface(save: save.rkey, at: nil))
            } label: {
              Text("Don’t bring it back").chip(isOn: false)
            }
          }
        }
        .padding(.leading, 40).padding(.bottom, 8)
      }
    }
  }

  private var detail: String {
    guard let time = save.resurfaceAt else { return "Brings it up again later" }
    let day = Date(timeIntervalSince1970: time / 1000)
    var format = Date.FormatStyle.dateTime.day().month()
    if !Calendar.current.isDate(day, equalTo: .now, toGranularity: .year) { format = format.year() }
    return (day <= .now ? "Came back " : "Comes back ") + day.formatted(format)
  }

  private func chip(_ title: LocalizedStringKey, _ choice: ComeBack) -> some View {
    let time = choice.date().milliseconds
    return Button {
      perform(.resurface(save: save.rkey, at: time))
    } label: {
      Text(title).chip(isOn: save.resurfaceAt == time)
    }
    .accessibilityAddTraits(save.resurfaceAt == time ? .isSelected : [])
  }
}

// MARK: - Collections, in a row

/// Those it's in, the pinned ones and a couple more, in a row that goes sideways to the rest.
private struct CollectionChips: View {
  let save: Save
  let library: LibraryModel
  let sides: Double
  let perform: (Change) -> Void
  let openAll: () -> Void
  /// Chosen once, so that none moves when it's tapped.
  @State private var offered: [String] = []

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(offered, id: \.self) { id in
          if let collection = library.library.collections[id] { chip(collection) }
        }
        Button(action: openAll) {
          Group {
            if offered.isEmpty {
              Label("Add to collection", systemImage: "folder.badge.plus")
            } else {
              Text("All collections")
            }
          }
          .chip(isOn: false)
        }
      }
      .padding(.horizontal, sides)
    }
    .scrollIndicators(.hidden)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .onAppear {
      let all = library.library.shelfCollections
      let filed = all.filter { save.collections.contains($0.id) }
      let others = all.filter { !save.collections.contains($0.id) }
      offered =
        (filed + others.filter(\.pinned) + others.filter { !$0.pinned }.prefix(2)).map(\.id)
    }
  }

  private func chip(_ collection: ShelfCollection) -> some View {
    let isIn = save.collections.contains(collection.id)
    return Button {
      perform(.collect(collection: collection.id, save: save.rkey, on: !isIn))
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
      .padding(.horizontal, 14).frame(minHeight: 38)
      .background(isOn ? Color.accentColor : Color(.chip), in: .capsule)
      .frame(minHeight: 44).contentShape(.rect)
  }
}

/// One after another, on as many rows as they need.
private struct LeadingRows: Layout {
  let spacing: Double

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    place(subviews, within: proposal.width ?? .infinity) { _, _, _ in }
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    _ = place(subviews, within: bounds.width) { subview, point, size in
      subview.place(
        at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y),
        proposal: ProposedViewSize(size))
    }
  }

  private func place(
    _ subviews: Subviews, within width: Double, _ put: (LayoutSubview, CGPoint, CGSize) -> Void
  ) -> CGSize {
    var (x, y, row, widest) = (0.0, 0.0, 0.0, 0.0)
    for subview in subviews {
      let size = subview.sizeThatFits(.unspecified)
      if x > 0, x + size.width > width {
        x = 0
        y += row
        row = 0
      }
      put(subview, CGPoint(x: x, y: y), size)
      row = max(row, size.height)
      widest = max(widest, x + size.width)
      x += size.width + spacing
    }
    return CGSize(width: widest, height: y + row)
  }
}

// MARK: - Appearance

/// How the text is set, with the small page over it showing each change.
private struct AppearanceChoices: View {
  let reader: ReaderController
  @AppStorage(AppColors.key) private var colors = AppColors.automatic

  var body: some View {
    VStack(spacing: 8) {
      choices(ReaderSettings.Font.allCases, reader.settings.font) {
        reader.settings.font = $0
      } label: {
        switch $0 {
        case .serif: Text("Serif").font(.custom("Charter", size: 16))
        case .literata: Text("Literata").font(.custom("Iowan Old Style", size: 16))
        case .sans: Text("Sans")
        case .mono: Text("Mono").font(.system(size: 15, design: .monospaced))
        }
      }
      HStack(spacing: 8) {
        HStack(spacing: 0) {
          sizeButton("Smaller text", 14, by: -2)
          Text(reader.settings.fontSize, format: .number).foregroundStyle(.secondary)
            .monospacedDigit().frame(minWidth: 26)
            .accessibilityLabel("Text size \(reader.settings.fontSize)")
          sizeButton("Larger text", 22, by: 2)
        }
        .capsule()
        choices([ReaderSettings.Layout.scroll, .pages], reader.settings.layout) {
          reader.settings.layout = $0
        } label: {
          Text($0 == .scroll ? "Scroll" : "Pages")
        }
      }
      choices(AppColors.allCases, colors) {
        colors = $0
      } label: {
        switch $0 {
        case .automatic: Text("Automatic")
        case .light: Text("Light")
        case .dark: Text("Dark")
        }
      }
    }
    .font(.subheadline)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }

  private func choices<Choice: Hashable>(
    _ all: [Choice], _ chosen: Choice, choose: @escaping (Choice) -> Void,
    @ViewBuilder label: @escaping (Choice) -> some View
  ) -> some View {
    HStack(spacing: 0) {
      ForEach(all, id: \.self) { choice in
        let isOn = choice == chosen
        Button {
          choose(choice)
        } label: {
          label(choice).fontWeight(isOn ? .semibold : .regular).lineLimit(1)
            .foregroundStyle(isOn ? Color(.onAccent) : .primary)
            .frame(maxWidth: .infinity, minHeight: 38)
            .background(isOn ? Color.accentColor : .clear, in: .capsule)
            .contentShape(.rect)
        }
        .accessibilityAddTraits(isOn ? .isSelected : [])
      }
    }
    .capsule()
  }

  private func sizeButton(_ title: LocalizedStringKey, _ size: Double, by step: Int) -> some View {
    let next = reader.settings.fontSize + step
    return Button {
      reader.settings.fontSize = next
    } label: {
      Text(verbatim: "A").font(.system(size: size)).frame(maxWidth: .infinity, minHeight: 38)
        .contentShape(.rect)
    }
    .accessibilityLabel(title)
    .disabled(!ReaderSettings.sizes.contains(next))
  }
}

extension View {
  fileprivate func capsule() -> some View {
    padding(3).background(Color(.chip), in: .capsule)
  }
}
