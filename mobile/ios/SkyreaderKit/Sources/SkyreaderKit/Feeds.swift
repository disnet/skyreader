import Foundation

// What the reader follows, by site, as `GET /api/sites` sends it
// (backend/src/services/sites.ts).

public struct SitePost: Codable, Hashable, Identifiable, Sendable {
  /// What the reader's marks on it go under: a feed item's guid, or a document's address.
  public var id: String
  public var url: String?
  public var title: String
  public var author: String?
  /// Its first lines.
  public var excerpt: String
  public var image: String?
  public var publishedAt: Milliseconds
  /// Nil when not known.
  public var words: Int?
  /// Opened, on any device.
  public var read: Bool
  /// By hand.
  public var hidden: Bool
  /// What's in it that the reader asked to be warned of.
  public var warning: String?
  /// The rkey of the one it's from, in the one long list.
  public var site: String?

  public var published: Date { Date(timeIntervalSince1970: publishedAt / 1000) }

  /// Feeds have all sorts in there, and only a web page can be opened or read.
  public var webURL: URL? {
    url.flatMap(URL.ofLink).flatMap {
      ["http", "https"].contains($0.scheme?.lowercased()) && $0.host != nil ? $0 : nil
    }
  }

  var webAddress: String? { webURL == nil ? nil : url }
}

/// Keeps posts off the page.
public enum SiteRule: Codable, Hashable, Sendable {
  case title(String)
  case under(Int)

  /// What the server takes: letters in a title, and rules for a site.
  private static let longestTitle = 100
  public static let most = 20

  /// For what the reader typed. The server counts as JavaScript does.
  public static func title(typed: String) -> SiteRule? {
    var words = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    while words.utf16.count > longestTitle { words.removeLast() }
    return words.isEmpty ? nil : .title(words)
  }

  private enum Key: String, CodingKey { case title, under }

  public init(from decoder: Decoder) throws {
    let json = try decoder.container(keyedBy: Key.self)
    if let words = try json.decodeIfPresent(String.self, forKey: .title) {
      self = .title(words)
    } else {
      self = .under(try json.decode(Int.self, forKey: .under))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var json = encoder.container(keyedBy: Key.self)
    switch self {
    case .title(let words): try json.encode(words, forKey: .title)
    case .under(let count): try json.encode(count, forKey: .under)
    }
  }

  public func hides(_ post: SitePost) -> Bool {
    switch self {
    case .title(let words): post.title.range(of: words, options: .caseInsensitive) != nil
    // One of unknown length may be a long one.
    case .under(let count): post.words.map { $0 < count } ?? false
    }
  }
}

/// How much space a site has on the page.
public enum Room: Int, Codable, CaseIterable, Sendable {
  case none, line, some, lots

  /// How many of its posts are there.
  public var posts: Int {
    switch self {
    case .none: 0
    case .line: 1
    case .some, .lots: 3
    }
  }

  /// A step to more or less. Never off the page, which is only ever chosen.
  public func stepped(_ step: Int) -> Room {
    Room(rawValue: min(max(rawValue + step, Room.line.rawValue), Room.lots.rawValue))!
  }
}

public struct Site: Codable, Hashable, Identifiable, Sendable {
  public enum Kind: String, Codable, Sendable { case feed, document }

  /// The subscription's.
  public var rkey: String
  public var kind: Kind
  public var title: String
  public var siteUrl: String?
  public var icon: String?
  public var folder: String?
  public var room: Room
  public var rules: [SiteRule]
  /// Its latest, newest first.
  public var posts: [SitePost]

  public var id: String { rkey }

  init(
    rkey: String, kind: Kind, title: String, siteUrl: String? = nil, icon: String? = nil,
    folder: String? = nil, room: Room, rules: [SiteRule], posts: [SitePost]
  ) {
    self.rkey = rkey
    self.kind = kind
    self.title = title
    self.siteUrl = siteUrl
    self.icon = icon
    self.folder = folder
    self.room = room
    self.rules = rules
    self.posts = posts
  }

  /// One that isn't followed, for its icon.
  public init(title: String, siteUrl: String?, icon: String?) {
    self.init(
      rkey: "", kind: .feed, title: title, siteUrl: siteUrl, icon: icon, room: .none, rules: [],
      posts: [])
  }

  public enum Reason: Hashable, Sendable {
    case byHand
    case rule(SiteRule)
  }

  /// Why a post isn't on the page.
  public func reason(toHide post: SitePost) -> Reason? {
    post.hidden ? .byHand : rules.first { $0.hides(post) }.map(Reason.rule)
  }

  public func hides(_ post: SitePost) -> Bool { reason(toHide: post) != nil }

  /// How its title starts, if others of its site's do too, and none has that further on: "Open
  /// thread:".
  public func opening(sharedBy post: SitePost) -> String? {
    guard rules.count < SiteRule.most, let colon = post.title.firstIndex(of: ":") else {
      return nil
    }
    let opening = post.title[...colon]
    let alike = posts.filter { $0.id != post.id && SiteRule.title(String(opening)).hides($0) }
    let isShared = !alike.isEmpty && alike.allSatisfy { $0.title.hasPrefix(opening) }
    return (5...31).contains(opening.count) && isShared ? String(opening) : nil
  }

  public var visiblePosts: [SitePost] { posts.filter { !hides($0) } }
}

struct SitesPage: Decodable {
  var sites: [Site]

  private enum Key: CodingKey { case sites }
  private struct Readable: Decodable {
    var site: Site?
    init(from decoder: Decoder) { site = try? Site(from: decoder) }
  }

  init(from decoder: Decoder) throws {
    // One the app can't read is left out, and the rest is there.
    sites = try decoder.container(keyedBy: Key.self).decode([Readable].self, forKey: .sites)
      .compactMap(\.site)
  }
}

/// When the reader looked at Feeds, by the web app's rules
/// (`frontend/src/lib/utils/lastVisit.ts`). All their devices share one.
public struct FeedsVisit: Codable, Equatable, Sendable {
  /// When the visit before this one ended.
  public var marker: Milliseconds?
  public var lastSeen: Milliseconds?

  /// Away for longer, coming back is another visit.
  private static let gap: Milliseconds = 30 * 60 * 1000
  private static let clockSkew: Milliseconds = 5 * 60 * 1000

  public init(marker: Milliseconds? = nil, lastSeen: Milliseconds? = nil) {
    self.marker = marker
    self.lastSeen = lastSeen
  }

  func touched(at now: Milliseconds) -> FeedsVisit {
    guard let lastSeen, lastSeen <= now + Self.clockSkew else { return .init(lastSeen: now) }
    if now - lastSeen > Self.gap { return .init(marker: lastSeen, lastSeen: now) }
    return .init(marker: marker, lastSeen: max(lastSeen, now))
  }
}

/// The page's sites, divided by when each last had something.
public struct SiteGroup: Identifiable, Sendable {
  public var title: String
  public var sites: [Site]
  public var id: String { title }
}

extension [Site] {
  /// Those with room on the page and something to show, the one with the newest post first.
  public func grouped(
    since marker: Milliseconds?, now: Date = .now, calendar: Calendar = .current
  ) -> [SiteGroup] {
    let shown = compactMap { site -> (site: Site, latest: Milliseconds)? in
      guard site.room != .none, let latest = site.visiblePosts.first else { return nil }
      return (site, latest.publishedAt)
    }
    .sorted { ($1.latest, $0.site.rkey) < ($0.latest, $1.site.rkey) }
    let week = now.milliseconds - 7 * 24 * 60 * 60 * 1000
    var groups: [SiteGroup] = []
    func add(_ title: String, _ sites: [Site]) {
      if !sites.isEmpty { groups.append(SiteGroup(title: title, sites: sites)) }
    }
    let new = marker ?? .infinity
    add(
      marker.map {
        switch time(of: $0, now: now, calendar: calendar) {
        case .some(let time): "Since " + time
        case nil: "Since you were last here"
        }
      } ?? "",
      shown.filter { $0.latest > new }.map(\.site))
    let rest = shown.filter { $0.latest <= new }
    add(
      groups.isEmpty ? "This week" : "Earlier this week",
      rest.filter { $0.latest > week }.map(\.site)
    )
    add("A while ago", rest.filter { $0.latest <= week }.map(\.site))
    return groups
  }

  /// By name, as on a shelf: "The" doesn't count.
  public var byName: [Site] {
    func name(_ site: Site) -> String {
      site.title.replacing(/^the\s+/.ignoresCase(), with: "")
    }
    return sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
  }

  /// Their latest posts in one list, for when there's no connection to ask for it.
  func longList(now: Date) -> [SitePost] {
    let month = now.milliseconds - 30 * 24 * 60 * 60 * 1000
    var seen: Set<String> = []
    return flatMap { site in
      site.posts.map { post in
        var post = post
        post.site = site.rkey
        return post
      }
    }
    .filter { $0.publishedAt > month && seen.insert($0.id).inserted }
    .sorted { $0.publishedAt > $1.publishedAt }
  }

  /// The folders the reader has put them in.
  public var folders: [String] {
    Set(compactMap(\.folder)).sorted {
      $0.localizedStandardCompare($1) == .orderedAscending
    }
  }
}

extension FeedsVisit {
  /// For the place in the long list where the visit before this one ended.
  public func line(now: Date = .now, calendar: Calendar = .current) -> String? {
    guard let marker else { return nil }
    guard let time = time(of: marker, now: now, calendar: calendar) else {
      return "You were last here before these"
    }
    return "You were here " + (time.first?.isUppercase == true ? "on " + time : time)
  }
}

/// How one would say when the last visit was. Nil if that's over a week ago.
private func time(of marker: Milliseconds, now: Date, calendar: Calendar) -> String? {
  let last = Date(timeIntervalSince1970: marker / 1000)
  let days =
    calendar.dateComponents(
      [.day], from: calendar.startOfDay(for: last), to: calendar.startOfDay(for: now)
    ).day ?? 0
  let hour = calendar.component(.hour, from: last)
  switch days {
  case ...0: return hour < 4 ? "last night" : "earlier today"
  case 1: return hour >= 18 ? "last night" : "yesterday"
  case 2..<7:
    let day = calendar.weekdaySymbols[calendar.component(.weekday, from: last) - 1]
    return day
  default: return nil
  }
}

// MARK: - Requests

extension SkyreaderClient {
  func sites() async throws -> [Site] {
    let page: SitesPage = try await get("/api/sites")
    return page.sites
  }

  /// A post's text, and whether that's all of it: a feed may only have a summary.
  func text(ofPost id: String, in site: String) async throws -> (html: String, isWhole: Bool) {
    struct Answer: Decodable {
      var html: String
      var whole: Bool
    }
    let answer: Answer = try await get("/api/sites/\(site)/text", ["id": id])
    return (answer.html, answer.whole)
  }

  /// All a site has posted, a page at a time, and how many come before the next one.
  func posts(of site: String, after: Int) async throws -> (posts: [SitePost], next: Int?) {
    struct Page: Decodable {
      var posts: [SitePost]
      var next: Int?
    }
    let page: Page = try await get("/api/sites/\(site)/posts", ["after": String(after)])
    return (page.posts, page.next)
  }

  /// The last month's posts of every site with room on the page, a page at a time.
  func longList(
    in folder: String?, after cursor: String?
  ) async throws -> (posts: [SitePost], next: String?) {
    struct Page: Decodable {
      var posts: [SitePost]
      var next: String?
    }
    var query: [String: String] = [:]
    query["folder"] = folder
    query["cursor"] = cursor
    let page: Page = try await get("/api/sites/posts", query)
    return (page.posts, page.next)
  }

  func feedsVisit() async throws -> FeedsVisit {
    struct Settings: Decodable { var feedsVisit: FeedsVisit? }
    let settings: Settings = try await get("/api/settings")
    return settings.feedsVisit ?? FeedsVisit()
  }

  func send(_ visit: FeedsVisit) async throws {
    try await send("PUT", "/api/settings", body: JSONEncoder().encode(["feedsVisit": visit]))
  }

  func send(_ change: FeedChange) async throws {
    struct Mark: Encodable {
      var itemKey: String
      var itemType: String
      var label: String
      var updatedAt: Milliseconds
    }
    func mark(_ id: String, _ kind: Site.Kind, _ label: String, _ isOn: Bool) async throws {
      let mark = Mark(
        itemKey: id, itemType: kind == .document ? "document" : "article", label: label,
        updatedAt: change.time)
      try await send(
        isOn ? "POST" : "DELETE", "/api/labels", body: JSONEncoder().encode(mark))
    }
    switch change.what {
    case .open(let id, let kind): try await mark(id, kind, "read", true)
    case .hide(let id, let kind, let isHidden): try await mark(id, kind, "hidden", isHidden)
    case .room(let site, let room):
      try await send("PATCH", "/api/sites/\(site)", body: JSONEncoder().encode(["room": room]))
    case .rules(let site, let rules):
      try await send("PATCH", "/api/sites/\(site)", body: JSONEncoder().encode(["rules": rules]))
    case .unfollow(let site):
      try await send("DELETE", "/api/subscriptions/\(site)", body: nil)
    }
  }
}

/// Something the reader did on the page.
struct FeedChange: Codable, Equatable, Sendable {
  enum What: Codable, Equatable, Sendable {
    case open(post: String, Site.Kind)
    case hide(post: String, Site.Kind, Bool)
    case room(site: String, Room)
    case rules(site: String, [SiteRule])
    case unfollow(site: String)
  }

  var what: What
  var time: Milliseconds

  /// Unfollowing loses what only the server has of a site, such as its folder, so it's sent once
  /// it can't be undone any more.
  static let undoable: Milliseconds = 30 * 1000

  var isUnfollow: Bool { if case .unfollow = what { true } else { false } }

  func isHeld(at now: Date) -> Bool {
    guard isUnfollow else { return false }
    // The clock may have been set back since.
    return (0..<Self.undoable).contains(now.milliseconds - time)
  }

  func apply(to sites: inout [Site]) {
    // Followed twice, as a writer and as their publication, a post is under both.
    for site in sites.indices { apply(to: &sites[site].posts) }
    switch what {
    case .open, .hide: break
    case .room(let rkey, let room):
      for site in sites.indices where sites[site].rkey == rkey { sites[site].room = room }
    case .rules(let rkey, let rules):
      for site in sites.indices where sites[site].rkey == rkey { sites[site].rules = rules }
    case .unfollow(let rkey): sites.removeAll { $0.rkey == rkey }
    }
  }

  func apply(to posts: inout [SitePost]) {
    switch what {
    case .open(let id, _):
      for post in posts.indices where posts[post].id == id { posts[post].read = true }
    case .hide(let id, _, let isHidden):
      for post in posts.indices where posts[post].id == id { posts[post].hidden = isHidden }
    case .room, .rules, .unfollow: break
    }
  }
}
