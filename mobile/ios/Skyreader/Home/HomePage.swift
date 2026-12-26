import SkyreaderKit
import SwiftUI

/// Where the reader picks up from: what they're reading stands open at the top, and under it are a
/// few things worth coming back to.
struct HomePage: View {
  let handle: String
  let home: HomeReading
  let showQueue: () -> Void
  let showShelf: () -> Void
  @Environment(LibraryModel.self) private var model
  @Environment(\.colorScheme) private var colorScheme
  /// Read so that what depends on the day is worked out again when the reader comes back.
  @Environment(\.scenePhase) private var scenePhase
  @AppStorage("home") private var kept = Data()
  @State private var opened: [Opened] = []
  @State private var isArranging = false
  /// From further down, until they're shuffled.
  @State private var sample: [String] = []
  /// Two across on a phone, and one when the text is very large.
  @ScaledMetric(relativeTo: .headline) private var tileWidth = 150.0

  private var layout: HomeLayout {
    (try? JSONDecoder().decode(HomeLayout.self, from: kept)) ?? HomeLayout()
  }

  var body: some View {
    let _ = scenePhase
    let onDesk = model.desk.pieces.compactMap { model.library.saves[$0] }
    let pieces = onDesk.isEmpty ? model.library.halfRead(3) : onDesk
    NavigationStack(path: $opened) {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          header.padding(.horizontal, 20)
            .onGeometryChange(for: Double.self) {
              $0.frame(in: .global).minY
            } action: {
              let isUnder = $0 < home.layout.top - 2
              if home.isUnderClock != isUnder { home.isUnderClock = isUnder }
            }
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
            HomeDesk(pieces: pieces, hasRoom: !model.desk.isFull, home: home)
              .padding(.top, 18)
              .accessibilityElement(children: .contain)
              .accessibilityLabel(onDesk.isEmpty ? "Left half read" : "Your Desk")
            sections(besides: Set(pieces.map(\.rkey)))
            Button("Arrange Home") { isArranging = true }
              .padding(.horizontal, 18).frame(maxWidth: .infinity, minHeight: 44)
              .padding(.top, 26)
          }
        }
        .padding(.bottom, 24)
        .background(alignment: .top) { ground }
      }
      .background(Color(.systemGroupedBackground))
      .overlay(alignment: .top) { ClockShade(home: home) }
      .scrollDismissesKeyboard(.interactively)
      .refreshes(model)
      .toolbar(.hidden, for: .navigationBar)
      .task(id: sitting(pieces)) {
        let sitting = sitting(pieces)
        guard sitting.isWanted else { return }
        await home.pictures.take(sitting.poses, in: sitting.order, of: model)
      }
      .opensSaves(of: model, $opened)
    }
    .sheet(isPresented: $isArranging) {
      ArrangeHome(
        layout: .init(get: { layout }, set: { kept = (try? JSONEncoder().encode($0)) ?? kept }))
    }
  }

  /// The pages to have pictures of, while nothing's in the way.
  private struct Sitting: Equatable {
    var order: [String]
    var poses: [String: PagePictures.Pose]
    var isWanted: Bool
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
    ForEach(layout.shown) { section in
      switch section {
      case .backAgain:
        let due = model.library.dueBack()
        if !due.isEmpty {
          titled(section) { stack(due, in: section) }
        }
      case .highlight:
        HomeHighlight(home: home) { content in titled(section) { content } }
      case .recentlySaved:
        let saves = model.library.recentlySaved(3, besides: pieces)
        if !saves.isEmpty {
          titled(section, "Queue", showQueue) { stack(saves, in: section) }
        }
      case .pinned:
        let pinned = model.library.pinnedCollections
        if !pinned.isEmpty { titled(section, "Shelf", showShelf) { tiles(pinned) } }
      case .furtherDown:
        let shown = pieces.union(
          layout.shows(.recentlySaved)
            ? model.library.recentlySaved(3, besides: pieces).map(\.rkey) : [])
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

  private func shuffle(besides others: Set<String>) {
    sample = model.library.fromFurtherDown(3, besides: others).map(\.rkey)
  }

  private func titled(
    _ section: HomeSection, _ more: LocalizedStringKey? = nil, _ show: @escaping () -> Void = {},
    @ViewBuilder _ content: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(section.title).font(.title3.bold()).accessibilityAddTraits(.isHeader)
        Spacer()
        if let more {
          Button(more, action: show).font(.subheadline)
            .frame(minHeight: 44).contentShape(.rect)
            .padding(.vertical, -9)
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

  private func tiles(_ collections: [ShelfCollection]) -> some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: min(tileWidth, 300)), spacing: 12, alignment: .top)],
      spacing: 12
    ) {
      ForEach(collections) { collection in
        Button {
          opened = [.collection(collection.id)]
        } label: {
          HomeTile(collection: collection)
        }
        .buttonStyle(.plain)
      }
    }
  }
}

/// There's no bar to keep the clock readable. Apart from the page, whose lists needn't be worked
/// out again in the middle of a scroll.
private struct ClockShade: View {
  let home: HomeReading

  var body: some View {
    Rectangle().fill(.ultraThinMaterial)
      .mask(
        LinearGradient(
          stops: [.init(color: .black, location: 0.7), .init(color: .clear, location: 1)],
          startPoint: .top, endPoint: .bottom)
      )
      .frame(height: home.layout.top + 8)
      .opacity(home.isUnderClock ? 1 : 0)
      .animation(.easeOut(duration: 0.15), value: home.isUnderClock)
      .ignoresSafeArea(edges: .top)
      .allowsHitTesting(false)
  }
}

extension HomeSection {
  var title: LocalizedStringKey {
    switch self {
    case .backAgain: "Back again"
    case .highlight: "From your highlights"
    case .recentlySaved: "Recently saved"
    case .pinned: "Pinned collections"
    case .furtherDown: "From further down"
    }
  }

  var about: LocalizedStringKey {
    switch self {
    case .backAgain: "What you asked to see again, once it’s due"
    case .highlight: "One at a time"
    case .recentlySaved: "The newest in your Queue"
    case .pinned: "From your Shelf"
    case .furtherDown: "A few from your Queue, at random"
    }
  }
}

/// A pinned collection: its name, and what was filed in it last, by title. Not all have pictures.
private struct HomeTile: View {
  let collection: ShelfCollection
  @Environment(LibraryModel.self) private var model

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(collection.name).font(.headline).lineLimit(2)
      ForEach(Array(model.library.newest(in: collection, 2).enumerated()), id: \.element.id) {
        if $0 > 0 { Divider() }
        Text($1.displayTitle).font(.system(.footnote, design: .serif))
          .foregroundStyle(.secondary).lineLimit(2)
      }
      Spacer(minLength: 0)
      let count = model.library.saves(in: collection).count
      Text(count == 1 ? "1 save" : "\(count) saves").font(.footnote).foregroundStyle(.secondary)
    }
    .multilineTextAlignment(.leading)
    .padding(14)
    .frame(maxWidth: .infinity, minHeight: 138, maxHeight: .infinity, alignment: .topLeading)
    .background(
      Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 22, style: .continuous)
    )
    .contentShape(.rect)
  }
}

/// Which sections Home has, and in what order.
private struct ArrangeHome: View {
  @Binding var layout: HomeLayout
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(layout.order) { section in
            Toggle(
              isOn: .init(get: { layout.shows(section) }, set: { layout.show(section, $0) })
            ) {
              VStack(alignment: .leading, spacing: 2) {
                Text(section.title)
                Text(section.about).font(.footnote).foregroundStyle(.secondary)
              }
            }
            .accessibilityIdentifier("home-\(section.rawValue)")
          }
          .onMove {
            var order = layout.order
            order.move(fromOffsets: $0, toOffset: $1)
            layout.arrange(order)
          }
        } footer: {
          Text("Your Desk stays at the top.")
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
