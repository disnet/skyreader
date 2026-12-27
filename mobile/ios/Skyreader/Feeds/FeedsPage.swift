import SkyreaderKit
import SwiftUI

/// The sites the reader follows, each a card with its latest few posts, however often it has
/// any. There's nothing to clear: a post opened only turns grey.
struct FeedsPage: View {
  let handle: String
  let home: HomeReading
  let isShown: Bool
  @Environment(FeedsModel.self) private var feeds
  @Environment(\.scenePhase) private var scenePhase
  @State private var folder: String?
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
    NavigationStack {
      list
        .leadingTitle(folder ?? "Feeds") { title in
          if folders.isEmpty {
            title
          } else {
            TitleMenu(title: title) {
              Picker("Show", selection: $folder) {
                Label("Feeds", systemImage: "newspaper").tag(String?.none)
                ForEach(folders, id: \.self) {
                  Label($0, systemImage: "folder").tag(String?.some($0))
                }
              }
            }
          }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { AccountMenu(handle: handle) } }
    }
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
        Text("That’s all of it.").font(.footnote).foregroundStyle(.secondary)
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
      ContentUnavailableView(
        "Nothing here yet", systemImage: "newspaper",
        description: Text("The latest from each site you follow on Skyreader stands here."))
    } else if !feeds.isLoaded || feeds.isFetching {
      ProgressView("Getting your feeds…")
    } else if feeds.problem == nil {
      ContentUnavailableView(
        "No connection", systemImage: "wifi.slash",
        description: Text("Your feeds arrive when you’re back online. Pull down to try again."))
    }
  }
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

  var body: some View {
    let posts = Array(site.visiblePosts.prefix(site.room.posts))
    if site.room != .line {
      HStack(spacing: 9) {
        FollowedIcon(site: site).frame(width: iconSize, height: iconSize)
        Text(site.title).font(.subheadline.weight(.semibold)).lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 0)
        Menu {
          RoomPicker(site: site)
        } label: {
          Image(systemName: "ellipsis").foregroundStyle(Color(.secondaryLabel))
            .frame(width: 44, height: 40).contentShape(.rect)
        }
        .accessibilityLabel("Room for \(site.title)")
      }
      .frame(minHeight: 40)
      .modifier(CardRow(row: "\(site.rkey) name", site: site.rkey, places: places))
      .padding(.trailing, -10)
    }
    ForEach(posts) { post in
      PostRow(
        post: post, site: site, home: home, isLarge: site.room == .lots && post == posts.first,
        isPinched: isPinched, iconSize: iconSize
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

/// How much room a site has, for one who'd rather not pinch.
struct RoomPicker: View {
  let site: Site
  @Environment(FeedsModel.self) private var feeds

  var body: some View {
    Picker(
      "Room on the page",
      selection: .init(
        get: { site.room }, set: { room in withAnimation(.snappy) { feeds.give(site, room) } })
    ) {
      Label("A line", systemImage: "minus").tag(Room.line)
      Label("Some", systemImage: "line.3.horizontal").tag(Room.some)
      Label("Lots", systemImage: "text.below.photo").tag(Room.lots)
    }
  }
}

private struct PostRow: View {
  let post: SitePost
  let site: Site
  let home: HomeReading
  /// With its picture and first lines.
  let isLarge: Bool
  let isPinched: Bool
  let iconSize: Double
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryPrompts.self) private var prompts

  private var isLine: Bool { site.room == .line }

  var body: some View {
    let isInQueue = feeds.isInQueue(post)
    Button {
      guard !isPinched else { return }
      let opened = OpenedPost(post: post, site: site, feeds: feeds)
      home.open(opened)
      feeds.open(post, in: site)
    } label: {
      label(isInQueue)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .spot(.post(site.rkey, post.id), in: home)
    .swipeActions(edge: .leading, allowsFullSwipe: true) { queueButton(isInQueue) }
    .swipeActions(edge: .trailing, allowsFullSwipe: true) { hideButton }
    .contextMenu {
      queueButton(isInQueue)
      hideButton
      if let url = post.webURL { ShareLink(item: url) }
      Menu("Room for \(site.title)", systemImage: "arrow.up.and.down") { RoomPicker(site: site) }
    } preview: {
      Peek(post: post, site: site)
    }
    .accessibilityValue(feeds.isNew(post) ? "New" : post.read ? "Opened" : "")
    .accessibilityIdentifier("post")
  }

  private func label(_ isInQueue: Bool) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if isLarge, post.warning == nil, let url = post.image.flatMap(URL.init) {
        PostPicture(url: url)
      }
      HStack(alignment: .firstTextBaseline, spacing: 9) {
        if isLine {
          FollowedIcon(site: site).frame(width: iconSize, height: iconSize)
            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
        }
        Text(post.title)
          .accessibilityLabel(isLine ? "\(site.title), \(post.title)" : post.title)
          .font(isLarge ? .headline : .body)
          .fontWeight(feeds.isNew(post) ? .semibold : isLarge ? .medium : .regular)
          .foregroundStyle(post.read ? .secondary : .primary)
          .lineLimit(isLine ? 1 : isLarge ? 3 : 2)
        Spacer(minLength: 0)
        if isInQueue {
          Image(systemName: "tray.full").font(.footnote).foregroundStyle(Color.accentColor)
            .accessibilityLabel("In your Queue")
        }
        Text(post.published.age).font(.footnote).foregroundStyle(.secondary)
          .accessibilityLabel(Text(post.published, format: .relative(presentation: .named)))
      }
      if let warning = post.warning {
        Text(warning).font(.footnote).foregroundStyle(.secondary)
      } else if isLarge, !post.excerpt.isEmpty {
        Text(post.excerpt).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
      }
    }
    .padding(.vertical, isLine ? 12 : 9)
  }

  private func queueButton(_ isInQueue: Bool) -> some View {
    Button(
      isInQueue ? "Take out of Queue" : "Save to Queue",
      systemImage: isInQueue ? "tray.and.arrow.up" : "tray.and.arrow.down"
    ) {
      feeds.toggleQueue(post, from: site, prompts)
    }
    .tint(.accentColor)
  }

  private var hideButton: some View {
    Button("Hide", systemImage: "eye.slash") {
      withAnimation(.snappy) { feeds.hide(post, in: site) }
      prompts.done = Done("Hidden") {
        withAnimation(.snappy) { feeds.hide(post, false, in: site) }
      }
    }
    .tint(.gray)
  }
}

/// A post held: its first lines.
private struct Peek: View {
  let post: SitePost
  let site: Site

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(site.title).font(.footnote).foregroundStyle(.secondary)
      Text(post.title).font(.headline)
      if let text = post.warning ?? (post.excerpt.isEmpty ? nil : post.excerpt) {
        Text(text).font(.subheadline).foregroundStyle(.secondary)
      }
    }
    .padding(18).frame(width: 320, alignment: .leading)
  }
}

extension FeedsModel {
  /// Into the Queue or out of it, with a way to undo that.
  func toggleQueue(_ post: SitePost, from site: Site, _ prompts: LibraryPrompts) {
    if isInQueue(post) {
      let undo = takeOut(post, from: site)
      prompts.done = Done("Out of your Queue") { undo() }
    } else if let undo = save(post, from: site) {
      prompts.done = Done("In your Queue") { undo() }
    } else {
      library.refusal = "Your phone couldn’t store that. It may be out of space."
    }
  }
}

extension Date {
  /// In as little room as there is: "5m", "3h", "2d", and then the day.
  var age: String {
    let minutes = max(0, Int(-timeIntervalSinceNow / 60))
    if minutes < 60 { return "\(max(1, minutes))m" }
    if minutes < 24 * 60 { return "\(minutes / 60)h" }
    if minutes < 7 * 24 * 60 { return "\(minutes / (24 * 60))d" }
    let isThisYear = Calendar.current.isDate(self, equalTo: .now, toGranularity: .year)
    return formatted(
      isThisYear ? .dateTime.month(.abbreviated).day() : .dateTime.month(.abbreviated).year())
  }
}
