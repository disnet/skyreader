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

  public func hides(_ post: SitePost) -> Bool {
    post.hidden || rules.contains { $0.hides(post) }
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
      marker.map { since($0, now: now, calendar: calendar) } ?? "",
      shown.filter { $0.latest > new }.map(\.site))
    let rest = shown.filter { $0.latest <= new }
    add(
      groups.isEmpty ? "This week" : "Earlier this week",
      rest.filter { $0.latest > week }.map(\.site)
    )
    add("A while ago", rest.filter { $0.latest <= week }.map(\.site))
    return groups
  }

  /// The folders the reader has put them in.
  public var folders: [String] {
    Set(compactMap(\.folder)).sorted {
      $0.localizedStandardCompare($1) == .orderedAscending
    }
  }
}

/// How one would say when the last visit was.
private func since(_ marker: Milliseconds, now: Date, calendar: Calendar) -> String {
  let last = Date(timeIntervalSince1970: marker / 1000)
  let days =
    calendar.dateComponents(
      [.day], from: calendar.startOfDay(for: last), to: calendar.startOfDay(for: now)
    ).day ?? 0
  let hour = calendar.component(.hour, from: last)
  switch days {
  case ...0: return hour < 4 ? "Since last night" : "Since earlier today"
  case 1: return hour >= 18 ? "Since last night" : "Since yesterday"
  case 2..<7:
    let day = calendar.weekdaySymbols[calendar.component(.weekday, from: last) - 1]
    return "Since " + day
  default: return "Since you were last here"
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
    }
  }
}

/// Something the reader did on the page.
struct FeedChange: Codable, Equatable, Sendable {
  enum What: Codable, Equatable, Sendable {
    case open(post: String, Site.Kind)
    case hide(post: String, Site.Kind, Bool)
    case room(site: String, Room)
  }

  var what: What
  var time: Milliseconds

  func apply(to sites: inout [Site]) {
    func change(_ id: String, _ change: (inout SitePost) -> Void) {
      // Followed twice, as a writer and as their publication, it's under both.
      for site in sites.indices {
        for post in sites[site].posts.indices where sites[site].posts[post].id == id {
          change(&sites[site].posts[post])
        }
      }
    }
    switch what {
    case .open(let id, _): change(id) { $0.read = true }
    case .hide(let id, _, let isHidden): change(id) { $0.hidden = isHidden }
    case .room(let rkey, let room):
      for site in sites.indices where sites[site].rkey == rkey { sites[site].room = room }
    }
  }
}
