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

  var body: some View {
    let _ = scenePhase
    let onDesk = model.desk.pieces.compactMap { model.library.saves[$0] }
    let pieces = onDesk.isEmpty ? model.library.halfRead(3) : onDesk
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
        ForEach(model.library.pinnedCollections) { collection in
          let saves = model.library.saves(in: collection)
          if !saves.isEmpty {
            titled(Text(collection.name), "See all", { opened = [.collection(collection.id)] }) {
              HomeLane(collection: collection.id, saves: saves, home: home)
            }
          }
        }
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
    titled(Text(section.title), more, show, content)
  }

  private func titled(
    _ title: Text, _ more: LocalizedStringKey? = nil, _ show: @escaping () -> Void = {},
    @ViewBuilder _ content: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        title.font(.title3.bold()).accessibilityAddTraits(.isHeader)
        Spacer()
        if let more {
          Button(more, action: show).font(.subheadline)
            .frame(minHeight: 44).contentShape(.rect)
            .padding(.vertical, -9)
            // Of which, for one of several.
            .accessibilityHint(title)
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
    case .pinned: "Each in a row of its own"
    case .furtherDown: "A few from your Queue, at random"
    }
  }
}

/// The start of a pinned collection, in its own order, to go through sideways.
private struct HomeLane: View {
  /// The rest is in the collection itself. As many as on the web.
  private static let limit = 12

  let collection: String
  let saves: [Save]
  let home: HomeReading
  @ScaledMetric(relativeTo: .headline) private var width = 158.0

  var body: some View {
    ScrollView(.horizontal) {
      LazyHStack(alignment: .top, spacing: 12) {
        ForEach(saves.prefix(Self.limit)) { save in
          Button {
            home.open(save.rkey, at: .lane(collection, save.rkey))
          } label: {
            LaneCard(save: save).frame(width: min(width, 280))
          }
          .buttonStyle(.plain)
          .contentShape(.contextMenuPreview, .rect(cornerRadius: 22, style: .continuous))
          .contextMenu { HomeActions(save: save) }
          .spot(.lane(collection, save.rkey), in: home)
          .accessibilityIdentifier("home-lane")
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

/// A save in a lane: its picture, or its site's icon, over its title. All are as tall.
private struct LaneCard: View {
  let save: Save
  @Environment(LibraryModel.self) private var model
  /// Goes up when its picture turns out not to be there, for the icon to take its place.
  @State private var missed = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      art.frame(height: 92).frame(maxWidth: .infinity).background(Color(.tertiarySystemFill))
        .clipped()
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
        .font(.footnote).foregroundStyle(.secondary)
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(12)
    }
    .background { CardGround(fraction: save.fractionUnderWay) }
    .clipShape(.rect(cornerRadius: 22, style: .continuous))
    .contentShape(.rect)
  }

  @ViewBuilder private var art: some View {
    let _ = missed
    if model.coverID(of: save) == nil {
      SiteIcon(save: save).frame(width: 28, height: 28)
    } else {
      Cover(save: save, isPlain: true) { missed += 1 }
    }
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
