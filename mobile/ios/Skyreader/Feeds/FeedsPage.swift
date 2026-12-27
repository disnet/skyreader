import SkyreaderKit
import SwiftUI

/// The sites the reader follows, each a card with its latest few posts, however often it has
/// any. There's nothing to clear: a post opened only turns grey.
struct FeedsPage: View {
  private enum Arrangement: Hashable { case bySite, longList }

  let handle: String
  let home: HomeReading
  let isShown: Bool
  @Environment(FeedsModel.self) private var feeds
  @Environment(\.scenePhase) private var scenePhase
  @State private var folder: String?
  @AppStorage("feeds.longList") private var isLong = false
  /// Down to the names of the sites.
  @State private var isFolded = false
  @State private var place = FeedsPlace()
  @State private var pinch: Pinch?
  @State private var places = CardPlaces()
  @GestureState private var isPinching = false

  /// Two fingers on a card.
  private struct Pinch {
    let site: String
    /// How far apart they were at the last change, against where they began.
    var from = 1.0
  }

  private var isLookedAt: Bool { isShown && scenePhase == .active }

  private var sites: [Site] {
    guard let folder else { return feeds.sites }
    return feeds.sites.filter { $0.folder == folder }
  }

  var body: some View {
    let folders = feeds.sites.folders
    NavigationStack(path: $place.path) {
      shown
        .leadingTitle(title) { title in
          TitleMenu(title: title) {
            if !folders.isEmpty {
              Picker("Show", selection: $folder) {
                Label("Feeds", systemImage: "newspaper").tag(String?.none)
                ForEach(folders, id: \.self) {
                  Label($0, systemImage: "folder").tag(String?.some($0))
                }
              }
            }
            Picker("Arrange", selection: arrangement) {
              Label("By site", systemImage: "rectangle.grid.1x2").tag(Arrangement.bySite)
              Label("One long list", systemImage: "list.bullet").tag(Arrangement.longList)
            }
          }
        }
        .toolbar {
          ToolbarItemGroup(placement: .topBarTrailing) {
            Button(
              isFolded ? "Unfold" : "Fold down to sites",
              systemImage: isFolded ? "rectangle.expand.vertical" : "rectangle.compress.vertical"
            ) {
              withAnimation(.snappy) { isFolded.toggle() }
            }
            Button("Find a site", systemImage: "plus") { place.isFinding = true }
            AccountMenu(handle: handle)
          }
        }
        .navigationDestination(for: Site.self) { SitePage(opened: $0, home: home) }
    }
    .sheet(item: $place.hiding) { HidePosts(site: $0) }
    .sheet(isPresented: $place.isFinding) { FindSite() }
    .environment(place)
    // The folder went, with the last site in it.
    .onChange(of: folders) { if let folder, !folders.contains(folder) { self.folder = nil } }
    .task(id: isLookedAt) {
      guard isLookedAt else { return }
      await feeds.load()
      feeds.look()
      if feeds.fetchedAt.map({ -$0.timeIntervalSinceNow > 120 }) ?? true {
        await feeds.refresh()
      }
      // A long read over the page is still the same visit.
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(300))
        if !Task.isCancelled { feeds.look() }
      }
    }
  }

  /// The bar has no room for a long one beside its buttons.
  private var title: String {
    guard let folder else { return "Feeds" }
    return folder.count > 12 ? folder.prefix(11).trimmingCharacters(in: .whitespaces) + "…" : folder
  }

  private var arrangement: Binding<Arrangement> {
    .init(
      get: { isLong ? .longList : .bySite },
      set: {
        isLong = $0 == .longList
        isFolded = false
      })
  }

  @ViewBuilder private var shown: some View {
    if isFolded {
      SiteNames(sites: sites)
    } else if isLong {
      LongList(folder: folder, home: home)
    } else {
      list
    }
  }

  private var list: some View {
    let groups = sites.grouped(since: feeds.visit.marker)
    return List {
      if let problem = feeds.problem {
        Text(problem).font(.subheadline).foregroundStyle(.secondary)
          .listRowBackground(Color.clear)
      }
      ForEach(groups) { group in
        ForEach(group.sites) { site in
          Section {
            SiteCard(site: site, home: home, isPinched: pinch != nil, places: places)
          } header: {
            if site.id == group.sites.first?.id {
              Text(group.title).font(.subheadline.weight(.semibold))
                .foregroundStyle(Color(.secondaryLabel))
                .textCase(nil)
            }
          }
        }
      }
      if !groups.isEmpty {
        VStack(spacing: 4) {
          Text("That’s all of it.").foregroundStyle(.secondary)
          if let away {
            Button(away) { withAnimation(.snappy) { isFolded = true } }
              .buttonStyle(.plain).foregroundStyle(Color.accentColor)
              .frame(minHeight: 44).multilineTextAlignment(.center)
          }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
      }
    }
    .listStyle(.insetGrouped)
    .listSectionSpacing(12)
    .environment(\.defaultMinListRowHeight, 10)
    .contentMargins(.top, 8, for: .scrollContent)
    .overlay { if groups.isEmpty { nothing } }
    .refreshable { await feeds.refresh() }
    .scrollDisabled(pinch != nil)
    .onGeometryChange(for: CGPoint.self) {
      $0.frame(in: .global).origin
    } action: {
      places.origin = $0
    }
    .simultaneousGesture(pinching)
    // One cut short doesn't say that it ended. The rows under the fingers hear of them lifting too.
    .onChange(of: isPinching) { if !isPinching { Task { pinch = nil } } }
    .sensoryFeedback(.impact(weight: .light), trigger: pinch?.from) { $0 != nil && $1 != nil }
  }

  /// The sites that are followed and not on the page.
  private var away: String? {
    let away = sites.byName.filter { $0.room == .none }.map(\.title)
    switch away.count {
    case 0: return nil
    case 1: return "\(away[0]) has no room here"
    case 2...3: return "\(away.formatted(.list(type: .and))) have no room here"
    default: return "\(away.count) sites have no room here"
    }
  }

  /// More room for the card under the fingers, or less, a step at a time.
  private var pinching: some Gesture {
    MagnifyGesture(minimumScaleDelta: 0.06)
      .updating($isPinching) { _, isPinching, _ in isPinching = true }
      .onChanged { value in
        if pinch == nil {
          pinch = places.site(at: value.startLocation).map { Pinch(site: $0) }
        }
        guard let pinch, let site = feeds.sites.first(where: { $0.rkey == pinch.site }) else {
          return
        }
        let change = value.magnification / pinch.from
        guard change > 1.28 || change < 0.78 else { return }
        self.pinch?.from = value.magnification
        let room = site.room.stepped(change > 1 ? 1 : -1)
        if room != site.room { withAnimation(.snappy) { feeds.give(site, room) } }
      }
  }

  @ViewBuilder private var nothing: some View {
    if feeds.hasSites {
      ContentUnavailableView {
        Label("Nothing here yet", systemImage: "newspaper")
      } description: {
        Text(away.map { $0 + "." } ?? "The latest from each site you follow stands here.")
      } actions: {
        if away != nil {
          Button("Show your sites") { withAnimation(.snappy) { isFolded = true } }
        } else {
          Button("Find a site") { place.isFinding = true }
        }
      }
    } else if !feeds.isLoaded || feeds.isFetching {
      ProgressView("Getting your feeds…")
    } else if feeds.problem == nil {
      ContentUnavailableView(
        "No connection", systemImage: "wifi.slash",
        description: Text("Your feeds arrive when you’re back online. Pull down to try again."))
    }
  }
}

/// Where the reader has gone from the page, and what they asked for there.
@MainActor @Observable
final class FeedsPlace {
  /// The site whose own page is open.
  var path: [Site] = []
  /// The one that some posts are to be hidden of.
  var hiding: Site?
  var isFinding = false

  func open(_ site: Site) { if path.last?.rkey != site.rkey { path.append(site) } }
}

/// Where each card's rows are on the screen, to tell which one is pinched.
@MainActor
private final class CardPlaces {
  /// The list's own.
  var origin = CGPoint.zero
  private var rows: [String: (site: String, frame: CGRect)] = [:]

  func keep(_ frame: CGRect, of row: String, in site: String) { rows[row] = (site, frame) }
  func forget(_ row: String) { rows[row] = nil }

  func site(at point: CGPoint) -> String? {
    let y = point.y + origin.y
    func distance(_ frame: CGRect) -> Double { max(frame.minY - y, y - frame.maxY, 0) }
    let nearest = rows.values.min { distance($0.frame) < distance($1.frame) }
    return nearest.flatMap { distance($0.frame) < 30 ? $0.site : nil }
  }
}

private struct SiteCard: View {
  let site: Site
  let home: HomeReading
  let isPinched: Bool
  let places: CardPlaces
  @ScaledMetric(relativeTo: .footnote) private var iconSize = 20.0
  @Environment(FeedsPlace.self) private var place

  var body: some View {
    let posts = Array(site.visiblePosts.prefix(site.room.posts))
    if site.room != .line {
      HStack(spacing: 9) {
        Button {
          if !isPinched { place.open(site) }
        } label: {
          HStack(spacing: 9) {
            FollowedIcon(site: site).frame(width: iconSize, height: iconSize)
            Text(site.title).font(.subheadline.weight(.semibold)).lineLimit(1)
            Spacer(minLength: 0)
          }
          .frame(minHeight: 40).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("site")
        Menu {
          SiteMenu(site: site)
        } label: {
          Image(systemName: "ellipsis").foregroundStyle(Color(.secondaryLabel))
            .frame(width: 44, height: 40).contentShape(.rect)
        }
        .accessibilityLabel("More for \(site.title)")
      }
      .frame(minHeight: 40)
      .modifier(CardRow(row: "\(site.rkey) name", site: site.rkey, places: places))
      .padding(.trailing, -10)
    }
    ForEach(posts) { post in
      PostRow(
        post: post, site: site, home: home,
        look: site.room == .line
          ? .line : site.room == .lots && post == posts.first ? .large : .plain,
        isPinched: isPinched
      )
      .modifier(CardRow(row: "\(site.rkey) \(post.id)", site: site.rkey, places: places))
    }
  }
}

private struct CardRow: ViewModifier {
  let row: String
  let site: String
  let places: CardPlaces
  /// Not said again when it comes back to the screen in the same place, as with another tab.
  @State private var place: CGRect?

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) {
        $0.frame(in: .global)
      } action: {
        place = $0
        places.keep($0, of: row, in: site)
      }
      .onAppear { if let place { places.keep(place, of: row, in: site) } }
      .onDisappear { places.forget(row) }
      .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
      .listRowSeparator(.hidden)
  }
}
