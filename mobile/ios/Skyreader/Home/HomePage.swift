import SkyreaderKit
import SwiftUI

/// Where the reader picks up from: what they're reading stands open at the top, and under it are a
/// few things worth coming back to.
struct HomePage: View {
  let handle: String
  let home: HomeReading
  let showQueue: () -> Void
  @Environment(LibraryModel.self) private var model
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var typeSize
  /// Read so that what depends on the day is worked out again when the reader comes back.
  @Environment(\.scenePhase) private var scenePhase
  @AppStorage("home") private var kept = Data()
  @State private var opened: [Opened] = []
  @State private var isArranging = false
  /// From further down, until they're shuffled.
  @State private var sample: [String] = []

  private var layout: HomeLayout {
    (try? JSONDecoder().decode(HomeLayout.self, from: kept)) ?? HomeLayout()
  }

  private var arranged: Binding<HomeLayout> {
    .init(get: { layout }, set: { kept = (try? JSONEncoder().encode($0)) ?? kept })
  }

  var body: some View {
    let _ = scenePhase
    let pieces = model.desk.pieces.compactMap { model.library.saves[$0] }
    NavigationStack(path: $opened) {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          header.padding(.horizontal, 20)
          if let problem = model.problem {
            Text(problem).font(.subheadline).foregroundStyle(Color(.secondaryLabel))
              .padding(.horizontal, 20).padding(.top, 10)
          }
          if model.library.saves.isEmpty {
            WhyEmpty {
              ContentUnavailableView(
                "Nothing to read", systemImage: "tray",
                description: Text("What you save in Skyreader lands here."))
            }
            .frame(maxWidth: .infinity, minHeight: 360)
          } else {
            HomeDesk(pieces: pieces, loose: model.desk.loose, home: home)
              .padding(.top, 18)
              .accessibilityElement(children: .contain)
              .accessibilityLabel("Your Desk")
            // The loose one is in its list too, to go back to.
            sections(besides: Set(pieces.map(\.rkey).filter { $0 != model.desk.loose }))
            if hasOnlyThisWayToHighlights {
              Button("All highlights") { opened = [.highlights] }
                .padding(.horizontal, 18).frame(maxWidth: .infinity, minHeight: 44)
                .padding(.top, 26).padding(.bottom, -26)
            }
            Button("Arrange Home") { isArranging = true }
              .padding(.horizontal, 18).frame(maxWidth: .infinity, minHeight: 44)
              .padding(.top, 26)
          }
        }
        .padding(.bottom, 24)
        .background(alignment: .top) { ground }
      }
      .background(Color(.systemGroupedBackground))
      .hasNoTopEdgeEffect()
      .scrollDismissesKeyboard(.interactively)
      .refreshes(model)
      .toolbar(.hidden, for: .navigationBar)
      // Opened from a list, or in another tab: it's the one to see.
      .onChange(of: model.desk.loose) { if let loose = $1 { home.centered = loose } }
      .task(id: sitting(near(pieces))) {
        let sitting = sitting(near(pieces))
        guard sitting.isWanted else { return }
        await home.pictures.take(sitting.poses, in: sitting.order, of: model)
      }
      .opensSaves(of: model, $opened)
    }
    .sheet(isPresented: $isArranging) {
      ArrangeHome(layout: arranged)
    }
  }

  /// The pages to have pictures of, while nothing's in the way.
  private struct Sitting: Equatable {
    var order: [String]
    var poses: [String: PagePictures.Pose]
    var isWanted: Bool
  }

  /// The one in the middle and those around it: a picture is a whole screen's.
  private func near(_ pieces: [Save]) -> [Save] {
    let atEnd = home.centered == HomeDesk.emptyPlace ? pieces.count - 1 : 0
    let middle = pieces.firstIndex { $0.rkey == home.centered } ?? atEnd
    return Array(pieces.dropFirst(max(0, min(middle - 2, pieces.count - 6))).prefix(6))
  }

  private func sitting(_ pieces: [Save]) -> Sitting {
    let poses = pieces.map {
      ($0.rkey, home.pictures.pose(of: $0, in: model, isDark: colorScheme == .dark))
    }
    return Sitting(
      order: pieces.map(\.rkey), poses: Dictionary(poses) { first, _ in first },
      isWanted: home.piece == nil && home.layout.width > 0 && scenePhase == .active)
  }

  /// The Desk's own, fading into what the lists are on.
  private var ground: some View {
    VStack(spacing: 0) {
      // On past the top, where it can be pulled down.
      Color(.ground).frame(height: 1100)
      LinearGradient(
        colors: [Color(.ground), Color(.systemGroupedBackground)], startPoint: .top,
        endPoint: .bottom
      )
      .frame(height: 320)
    }
    .padding(.horizontal, -home.layout.origin.x)
    .offset(y: -800)
    .accessibilityHidden(true)
  }

  private var header: some View {
    let now = Date.now
    let hour = Calendar.current.component(.hour, from: now)
    let greeting =
      switch hour {
      case 5..<12: "Good morning"
      case 12..<18: "Good afternoon"
      default: "Good evening"
      }
    return HStack(alignment: .bottom) {
      VStack(alignment: .leading, spacing: 0) {
        Text(now, format: .dateTime.weekday(.wide).month(.wide).day())
          .font(.subheadline).foregroundStyle(Color(.secondaryLabel))
        Text(greeting).font(.largeTitle.bold()).minimumScaleFactor(0.6).lineLimit(1)
          .accessibilityAddTraits(.isHeader)
      }
      Spacer()
      AccountMenu(handle: handle)
        .labelStyle(.iconOnly).font(.title2)
        .frame(width: 44, height: 44).contentShape(.circle)
        .floats(in: .circle)
    }
    .padding(.top, 6)
  }

  // MARK: Sections

  private func sections(besides pieces: Set<String>) -> some View {
    let recent = model.library.recentlySaved(HomeLane.limit, besides: pieces)
    return ForEach(layout.shown(pinned: model.library.pinnedCollections.map(\.id))) { section in
      switch section {
      case .backAgain:
        let due = model.library.dueBack()
        if !due.isEmpty {
          titled(section) { stack(due, in: section) }
        }
      case .highlight:
        HomeHighlight(home: home) { content in
          titled(section, "See all", { opened = [.highlights] }) { content }
        }
      case .recentlySaved:
        lane(section, recent, "Queue", showQueue)
      case .collection(let id):
        if let collection = model.library.collections[id] {
          lane(section, model.library.saves(in: collection), "See all") {
            opened = [.collection(id)]
          }
        }
      case .furtherDown:
        let shown = pieces.union(layout.shows(.recentlySaved) ? recent.map(\.rkey) : [])
        let saves = sample.compactMap { model.library.saves[$0] }
          .filter { !$0.isArchived && !shown.contains($0.rkey) }
        let rest = model.library.inbox.count { !shown.contains($0.rkey) }
        if rest > 0 {
          titled(section, "Shuffle", { shuffle(besides: shown) }) { stack(saves, in: section) }
            // The first time, and once those there have gone.
            .onChange(of: saves.isEmpty, initial: true) {
              if saves.isEmpty { shuffle(besides: shown) }
            }
        }
      }
    }
  }

  /// Their part of Home isn't there: it's switched off, or has none to show.
  private var hasOnlyThisWayToHighlights: Bool {
    let saves = model.library.saves.values
    if layout.shows(.highlight),
      saves.contains(where: { $0.highlights.contains(where: \.canBeRevisited) })
    {
      return false
    }
    return saves.contains { !$0.highlights.isEmpty }
  }

  private func shuffle(besides others: Set<String>) {
    sample = model.library.fromFurtherDown(3, besides: others).map(\.rkey)
  }

  @ViewBuilder private func lane(
    _ section: HomeSection, _ saves: [Save], _ more: LocalizedStringKey,
    _ show: @escaping () -> Void
  ) -> some View {
    if !saves.isEmpty {
      let sort = layout.sort(of: section)
      titled(section, more, show) {
        HomeLane(section: section, saves: saves.sorted(by: sort), home: home)
          // From its start again.
          .id(sort)
      }
    }
  }

  private func titled(
    _ section: HomeSection, _ more: LocalizedStringKey? = nil, _ show: @escaping () -> Void = {},
    @ViewBuilder _ content: () -> some View
  ) -> some View {
    let title = section.title(in: model.library)
    return VStack(alignment: .leading, spacing: 8) {
      // Text that large needs a line to itself.
      let line =
        typeSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
        : AnyLayout(HStackLayout(spacing: 16))
      line {
        title.font(.title3.bold()).accessibilityAddTraits(.isHeader)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let more {
          HStack(spacing: 16) {
            if !section.sorts.isEmpty {
              SortMenu(section: section, title: title, layout: arranged)
            }
            Button(more, action: show).font(.subheadline)
              .frame(minHeight: 44).contentShape(.rect)
              .padding(.vertical, -9)
              // Of which, for one of several.
              .accessibilityHint(title)
          }
        }
      }
      .padding(.horizontal, 4)
      content()
    }
    .padding(.horizontal, 16).padding(.top, 28)
    .frame(maxWidth: 700).frame(maxWidth: .infinity)
  }

  private func stack(_ saves: [Save], in section: HomeSection) -> some View {
    VStack(spacing: 10) {
      ForEach(saves) { save in
        Button {
          home.open(save.rkey, at: .save(section, save.rkey))
        } label: {
          SaveCard(
            save: save, saysArchived: section == .backAgain, saysShelved: true, saysHighlights: true
          )
          .padding(16).frame(maxWidth: .infinity, alignment: .leading)
          .background { CardGround(fraction: save.fractionUnderWay) }
          .clipShape(.rect(cornerRadius: 22, style: .continuous))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contentShape(.contextMenuPreview, .rect(cornerRadius: 22, style: .continuous))
        .contextMenu { HomeActions(save: save) }
        .spot(.save(section, save.rkey), in: home)
      }
    }
  }
}

extension View {
  /// From iOS 26, the system blurs what scrolls under the clock.
  @ViewBuilder fileprivate func hasNoTopEdgeEffect() -> some View {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) { scrollEdgeEffectHidden(true, for: .top) } else { self }
    #else
      self
    #endif
  }
}

extension HomeSection {
  func title(in library: Library) -> Text {
    switch self {
    case .backAgain: Text("Back again")
    case .highlight: Text("From your highlights")
    case .recentlySaved: Text("Recently saved")
    case .furtherDown: Text("From further down")
    case .collection(let id): Text(library.collections[id]?.name ?? "")
    }
  }

  var about: LocalizedStringKey {
    switch self {
    case .backAgain: "What you asked to see again, once it’s due"
    case .highlight: "One at a time"
    case .recentlySaved: "The newest in your Queue"
    case .furtherDown: "A few from your Queue, at random"
    case .collection: "Pinned collection"
    }
  }
}

extension LaneSort {
  fileprivate var title: LocalizedStringKey {
    switch self {
    case .own: "Collection order"
    case .newest: "Newest first"
    case .oldest: "Oldest first"
    case .shortest: "Shortest first"
    case .longest: "Longest first"
    }
  }
}

/// What order a lane is in. Blue once it isn't the lane's own.
private struct SortMenu: View {
  let section: HomeSection
  let title: Text
  @Binding var layout: HomeLayout

  var body: some View {
    let sort = layout.sort(of: section)
    Menu {
      Picker(
        "Sort", selection: .init(get: { sort }, set: { layout.sort(section, by: $0) })
      ) {
        ForEach(section.sorts, id: \.self) { Text($0.title) }
      }
    } label: {
      Image(systemName: "arrow.up.arrow.down").font(.subheadline)
        .foregroundStyle(
          sort == section.sorts.first ? Color(.secondaryLabel) : Color.accentColor
        )
        .frame(minWidth: 44, minHeight: 44).contentShape(.rect)
    }
    .padding(-9)
    .accessibilityLabel("Sort").accessibilityValue(Text(sort.title)).accessibilityHint(title)
    .accessibilityIdentifier("home-sort-\(section.rawValue)")
  }
}

/// The first of some saves, to go through sideways.
private struct HomeLane: View {
  /// The rest is where they come from. As many as on the web.
  static let limit = 12

  let section: HomeSection
  let saves: [Save]
  let home: HomeReading
  @ScaledMetric(relativeTo: .headline) private var width = 158.0

  var body: some View {
    ScrollView(.horizontal) {
      LazyHStack(alignment: .top, spacing: 12) {
        ForEach(saves.prefix(Self.limit)) { save in
          Button {
            home.open(save.rkey, at: .lane(section, save.rkey))
          } label: {
            LaneCard(save: save, width: min(width, 280))
          }
          .buttonStyle(.plain)
          .contentShape(.contextMenuPreview, .rect(cornerRadius: 22, style: .continuous))
          .contextMenu { HomeActions(save: save) }
          .spot(.lane(section, save.rkey), in: home)
          .accessibilityIdentifier("home-lane-\(section.rawValue)")
        }
      }
      .scrollTargetLayout()
    }
    .scrollTargetBehavior(.viewAligned)
    .contentMargins(.horizontal, 16, for: .scrollContent)
    .scrollIndicators(.hidden)
    // To the edges of the screen, however wide that is.
    .scrollClipDisabled()
    .padding(.horizontal, -16)
  }
}

/// A save in a lane: its picture, which goes on under its title, or else how it begins. All are
/// as tall.
private struct LaneCard: View {
  /// A picture's height, for its width.
  private static let shape = 0.68

  let save: Save
  let width: Double
  @Environment(LibraryModel.self) private var model
  /// Goes up when its picture turns out not to be there, for the words to take its place.
  @State private var missed = 0

  var body: some View {
    let _ = missed
    let isPictured = model.coverID(of: save) != nil
    words
      .padding(.top, height)
      .background(alignment: .top) {
        if isPictured {
          picture
        } else {
          Opening(save: save, size: 0.075 * width).padding([.top, .horizontal], 13)
            .frame(height: height).clipped()
        }
      }
      .frame(width: width)
      .background { Color(isPictured ? .secondarySystemGroupedBackground : .page) }
      .overlay(alignment: .bottom) { ReadLine(fraction: save.fractionUnderWay) }
      .clipShape(.rect(cornerRadius: 22, style: .continuous))
      .contentShape(.rect)
  }

  private var height: Double { Self.shape * width }

  /// It loses its lines on the way down, and then only its colours go on. Over both, the card's own
  /// colour comes in as slowly, enough by the title for the words to be read on any picture.
  private var picture: some View {
    let veil = 0.72
    let color = Color(.secondarySystemGroupedBackground)
    return VStack(spacing: 0) {
      CoverColors(save: save, shape: Self.shape).scaleEffect(y: -1)
        .overlay { Cover(save: save, isPlain: true) { missed += 1 }.fadesOut(from: 0.3) }
        .frame(height: height)
      CoverColors(save: save, shape: Self.shape)
    }
    .overlay {
      VStack(spacing: 0) {
        LinearGradient(
          gradient: .eased(from: 0.08) { color.opacity(veil * $0) }, startPoint: .top,
          endPoint: .bottom
        )
        .frame(height: 1.25 * height)
        color.opacity(veil)
      }
    }
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(save.displayTitle).font(.subheadline.weight(.semibold))
        .lineLimit(2, reservesSpace: true)
      HStack(spacing: 0) {
        Text(save.byline ?? " ").lineLimit(1)
        if let time = save.time {
          Text(save.byline == nil ? time : " · " + time).lineLimit(1).layoutPriority(1)
            .accessibilityLabel(save.spokenTime ?? time)
        }
        if save.isArchived {
          Image(systemName: "archivebox").padding(.leading, 5).accessibilityLabel("Archived")
        }
      }
      // `.secondary` would be too faint over some pictures.
      .font(.footnote).foregroundStyle(.primary.opacity(0.75))
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 13).padding(.top, 8).padding(.bottom, 14)
  }
}

/// Which sections Home has, and in what order.
private struct ArrangeHome: View {
  @Binding var layout: HomeLayout
  @Environment(LibraryModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  private var order: [HomeSection] {
    layout.order(pinned: model.library.pinnedCollections.map(\.id))
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(order) { section in
            Toggle(
              isOn: .init(get: { layout.shows(section) }, set: { layout.show(section, $0) })
            ) {
              VStack(alignment: .leading, spacing: 2) {
                section.title(in: model.library)
                Text(section.about).font(.footnote).foregroundStyle(.secondary)
              }
            }
            .accessibilityIdentifier("home-\(section.rawValue)")
          }
          .onMove {
            var order = self.order
            order.move(fromOffsets: $0, toOffset: $1)
            layout.arrange(order)
          }
        } footer: {
          Text("Your Desk stays at the top. Pin a collection to give it a place here.")
        }
      }
      // For the handles.
      .environment(\.editMode, .constant(.active))
      .navigationTitle("Arrange Home")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
  }
}
