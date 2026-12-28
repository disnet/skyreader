import Foundation
import Observation

// What people across the Atmosphere have said about a page, as the web app gathers it at the
// end of an article (`useAtmosphere`, `discussionFollows` and `discussionSort` in
// frontend/src/lib).

/// Where something was said.
public enum Lane: String, Codable, CaseIterable, Sendable {
  case linkblog, leaflet, bluesky, margin, semble
}

/// Someone who linked to the page, and what they said of it.
public struct Mention: Hashable, Identifiable, Sendable {
  public var id: String
  public var did: String
  /// Theirs, or else their handle.
  public var name: String
  public var avatar: URL?
  public var lane: Lane
  /// What they did, such as "posted".
  public var verb: String
  public var date: Date?
  public var likes = 0
  /// Where it is on the web.
  public var url: URL?
  /// The passage they marked.
  public var quote: String?
  /// Without the links and the headline that came with them. Nil when nothing's left.
  public var words: String?
  /// What they filed it under on Semble.
  public var collections: [String] = []
  /// The reader follows them on Bluesky.
  public var isFollowed = false

  var saysSomething: Bool { words != nil || quote != nil || !collections.isEmpty }
}

/// One page's discussion. How many there are is asked as the page is opened, and who they are
/// once it's wanted, which costs the server a request for each.
@MainActor @Observable
public final class Discussion {
  /// Those who said something: the people the reader follows, and then the most liked.
  public private(set) var said: [Mention] = []
  /// Those who only passed the link on.
  public private(set) var linked: [Mention] = []
  /// How many people it is in all. Nil until that's known.
  public private(set) var count: Int?
  /// How many of them the server didn't say more of: it only looks up each network's latest.
  public private(set) var unlisted = 0
  /// There may be more than that.
  public private(set) var isMore = false
  public private(set) var isLoading = false
  /// Nothing came, and not because there's nothing.
  public private(set) var hasFailed = false
  /// They're shown together, or the list would change under the reader's eyes. But one slow
  /// network doesn't hold up the rest for long.
  public var isReady: Bool { !isLoading || hasWaited }

  private enum Answer {
    case asked, failed
    case came([Mention], notes: [SembleContext.Note])
  }

  private let url: String
  /// The page's own record on the Atmosphere, which is what Leaflet's comments are on.
  private let document: String?
  /// What's over the text already, so needn't be repeated.
  private let titles: [String]
  private let client: SkyreaderClient
  @ObservationIgnored private var lanes: [LaneCount]?
  @ObservationIgnored private var answers: [Lane: Answer] = [:]
  @ObservationIgnored private var sharers: [LinkSharer]?
  @ObservationIgnored private var isAskingSharers = false
  @ObservationIgnored private var sharersHaveFailed = false
  @ObservationIgnored private var isOpen = false
  @ObservationIgnored private var countHasFailed = false
  @ObservationIgnored private var isCounted = false
  private var hasWaited = false
  /// Everything on its way.
  @ObservationIgnored private var counting: Task<Void, Never>?
  @ObservationIgnored private var asking: [Task<Void, Never>] = []

  init(url: String, document: String? = nil, titles: [String], client: SkyreaderClient) {
    self.url = url
    self.document = document
    self.titles = titles
    self.client = client
  }

  /// The server may still be looking when it's first asked, so it's asked again.
  public func findCount() {
    guard counting == nil, !isCounted else { return }
    countHasFailed = false
    counting = Task {
      for delay in [0, 5, 10] {
        if delay > 0 { try? await client.wait(.seconds(delay)) }
        guard let found = try? await client.mentions(of: url, document: document) else {
          countHasFailed = lanes == nil
          break
        }
        let isEmpty = found.total == 0
        // Not nobody, only nobody yet.
        if !isEmpty || found.pending != true || delay > 0 { lanes = found.lanes }
        if isOpen { ask() }
        update()
        isCounted = !isEmpty && found.pending != true || delay == 10
        if isCounted { break }
      }
      counting = nil
      update()
    }
    update()
  }

  /// Finds who they are, once. `retrying` asks again for what failed.
  public func open(retrying: Bool = false) {
    if retrying {
      for case (let lane, .failed) in answers { answers[lane] = nil }
      sharersHaveFailed = false
    }
    if !isOpen {
      isOpen = true
      asking.append(
        Task {
          try? await client.wait(.seconds(3))
          hasWaited = true
        })
    }
    findCount()
    ask()
    update()
  }

  private func ask() {
    // Semble has notes on a page that nobody's card is counted for.
    let counted = (lanes ?? []).filter { $0.count > 0 }.compactMap(\.known)
    for lane in Set(counted + [.semble]) {
      guard answers[lane] == nil else { continue }
      answers[lane] = .asked
      asking.append(
        Task {
          let found = try? await client.mentions(of: url, in: lane, document: document)
          answers[lane] =
            found.map { found in
              // Only now: cleaning what they wrote takes a moment.
              .came(
                found.entries.enumerated().map {
                  Mention($1, at: $0, in: lane, titles: titles)
                }, notes: found.sembleContext?.notes ?? [])
            } ?? .failed
          update()
        })
    }
    if sharers == nil, !isAskingSharers, !sharersHaveFailed {
      isAskingSharers = true
      asking.append(
        Task {
          // Without them it's still a discussion.
          sharers = try? await client.sharers(of: url)
          sharersHaveFailed = sharers == nil
          isAskingSharers = false
          update()
        })
    }
  }

  private func update() {
    var mentions: [Mention] = []
    var notes: [SembleContext.Note] = []
    var isAsking = isAskingSharers
    var anyFailed = countHasFailed
    for lane in Lane.allCases {
      guard let answer = answers[lane] else { continue }
      switch answer {
      case .asked: isAsking = true
      case .failed: anyFailed = true
      case .came(let found, let more):
        mentions += found
        notes += more
      }
    }
    isLoading = isOpen && (isAsking || (lanes == nil && counting != nil))
    if isOpen {
      let merged = Self.merge(mentions, notes: notes, sharers: sharers ?? [], titles: titles)
      (said, linked) = (merged.said, merged.linked)
      if let lanes { count = lanes.map(\.count).reduce(0, +) + merged.uncounted }
    } else if let lanes {
      count = lanes.map(\.count).reduce(0, +)
    }
    isMore = lanes?.contains(where: \.capped) ?? false
    unlisted = max(0, (count ?? 0) - said.count - linked.count)
    hasFailed = !isLoading && anyFailed && said.isEmpty && linked.isEmpty
  }

  /// Until nothing is on its way.
  func settle() async {
    while counting != nil || !asking.isEmpty {
      await counting?.value
      let now = asking
      asking = []
      for task in now { await task.value }
    }
  }

  // MARK: Putting it together

  static func merge(
    _ mentions: [Mention], notes: [SembleContext.Note], sharers: [LinkSharer],
    titles: [String]
  ) -> (said: [Mention], linked: [Mention], uncounted: Int) {
    let followed = Set(sharers.map(\.did))
    var all = mentions
    for place in all.indices { all[place].isFollowed = followed.contains(all[place].did) }
    // Reposts, mostly: they have no link of their own for a network to find them by.
    var known = Set(all.map(\.did))
    var uncounted = 0
    for sharer in sharers where known.insert(sharer.did).inserted {
      all.append(Mention(sharer, titles: titles))
      uncounted += 1
    }
    all.sort(by: Mention.leads)

    var linkers: Set<String> = []
    return (
      notes.map(Mention.init) + all.filter(\.saysSomething),
      all.filter { !$0.saysSomething && linkers.insert($0.did.isEmpty ? $0.id : $0.did).inserted },
      uncounted
    )
  }
}

extension LibraryModel {
  /// Nil for one that has no page on the web, such as an uploaded file.
  public func discussion(of save: Save) -> Discussion? {
    guard URL.ofPage(save.url) != nil else { return nil }
    return Discussion(url: save.url, titles: [save.displayTitle], client: client)
  }

  public func discussion(of post: SitePost, from site: Site) -> Discussion? {
    guard let url = post.webAddress else { return nil }
    return Discussion(
      url: url, document: site.kind == .document && post.id.hasPrefix("at://") ? post.id : nil,
      titles: [post.title, site.title], client: client)
  }
}

extension Mention {
  init(_ entry: MentionEntry, at place: Int, in lane: Lane, titles: [String]) {
    let collections = (entry.collections ?? []).map(\.name)
    self.init(
      id: "\(lane.rawValue)|\(place)", did: entry.did,
      name: Self.name(entry.displayName, entry.handle, entry.did),
      avatar: entry.avatar.flatMap(URL.ofPage), lane: lane,
      verb: entry.verb ?? (collections.isEmpty ? lane.verb : "saved"),
      date: entry.createdAt.flatMap(Self.date), likes: entry.likeCount ?? 0,
      url: entry.url.flatMap(URL.ofPage),
      quote: entry.quote.flatMap { $0.isEmpty ? nil : $0 },
      words: entry.note?.withoutLinkAndTitle(titles), collections: collections)
  }

  init(_ sharer: LinkSharer, titles: [String]) {
    let post = sharer.postUri.wholeMatch(of: /at:\/\/([^\/]+)\/app\.bsky\.feed\.post\/([^\/]+)/)
    self.init(
      id: "following|\(sharer.did)", did: sharer.did,
      name: Self.name(sharer.name, sharer.handle, sharer.did),
      avatar: sharer.avatar.flatMap(URL.ofPage), lane: .bluesky,
      verb: ["quote": "quoted", "repost": "reposted"][sharer.kind] ?? "posted",
      date: Date(timeIntervalSince1970: sharer.sharedAt / 1000),
      url: post.flatMap { URL(string: "https://bsky.app/profile/\($0.1)/post/\($0.2)") },
      // A repost's are those of whoever wrote it.
      words: sharer.kind == "repost" ? nil : sharer.text?.withoutLinkAndTitle(titles),
      isFollowed: true)
  }

  init(_ note: SembleContext.Note) {
    self.init(
      id: "note|" + note.id, did: note.author.did,
      name: Self.name(note.author.name, note.author.handle, note.author.did),
      avatar: note.author.avatarUrl.flatMap(URL.ofPage), lane: .semble, verb: "noted",
      date: note.createdAt.flatMap(Self.date), words: note.text)
  }

  private static func name(_ name: String?, _ handle: String?, _ did: String) -> String {
    let name = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !name.isEmpty { return name }
    // Semble doesn't always know who.
    let known = [handle ?? "", String(did.prefix(18))].first { !$0.isEmpty }
    return known.map { "@" + $0 } ?? "Someone"
  }

  private static func date(_ text: String) -> Date? {
    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text))
      ?? (try? Date.ISO8601FormatStyle().parse(text))
  }

  /// Those the reader follows first, newest first. Then the most liked, and then the newest.
  static func leads(_ one: Mention, _ other: Mention) -> Bool {
    if one.isFollowed != other.isFollowed { return one.isFollowed }
    if !one.isFollowed, one.likes != other.likes { return one.likes > other.likes }
    return (one.date ?? .distantPast) > (other.date ?? .distantPast)
  }
}

extension Lane {
  fileprivate var verb: String {
    switch self {
    case .linkblog: "noted"
    case .leaflet: "commented"
    case .bluesky: "posted"
    case .margin: "saved"
    case .semble: "referenced"
    }
  }
}

extension URL {
  /// Only a page on the web can be shown.
  fileprivate static func ofPage(_ address: String) -> URL? {
    ofLink(address).flatMap {
      ["http", "https"].contains($0.scheme?.lowercased()) && $0.host != nil ? $0 : nil
    }
  }
}

// MARK: From the server (backend/src/routes/feeds-v2.ts)

struct LaneCount: Decodable {
  var lane: String
  var count: Int
  var capped: Bool

  /// Nil for one this version of the app doesn't know.
  var known: Lane? { Lane(rawValue: lane) }
}

struct MentionCounts: Decodable {
  var total: Int
  var lanes: [LaneCount]
  /// It's still looking.
  var pending: Bool?
}

struct MentionEntry: Decodable {
  struct Collection: Decodable { var name: String }

  var did: String
  var handle, displayName, avatar, createdAt, note, url, verb, quote: String?
  var collections: [Collection]?
  var likeCount: Int?
}

struct SembleContext: Decodable {
  struct Author: Decodable {
    var did: String
    var handle, name, avatarUrl: String?
  }
  struct Note: Decodable {
    var id, text: String
    var author: Author
    var createdAt: String?
  }
  var notes: [Note]
}

/// Someone the reader follows on Bluesky who shared the page there.
struct LinkSharer: Decodable {
  var did: String
  var handle, name, avatar: String?
  /// "post", "quote" or "repost".
  var kind: String
  var postUri: String
  var text: String?
  var sharedAt: Milliseconds
}

extension SkyreaderClient {
  func mentions(of url: String, document: String?) async throws -> MentionCounts {
    struct Body: Encodable {
      var urls: [String]
      var docUris: [String: String]?
    }
    struct Answer: Decodable { var items: [MentionCounts] }
    let answer: Answer = try await post(
      "/api/v2/mentions", Body(urls: [url], docUris: document.map { [url: $0] }))
    guard let counts = answer.items.first else { throw SkyreaderError.unreadable }
    return counts
  }

  func mentions(of url: String, in lane: Lane, document: String?) async throws
    -> (entries: [MentionEntry], sembleContext: SembleContext?)
  {
    struct Body: Encodable {
      var url: String
      var lane: Lane
      var docUri: String?
    }
    struct Answer: Decodable {
      var entries: [MentionEntry]
      var sembleContext: SembleContext?
    }
    let answer: Answer = try await post(
      "/api/v2/mention-lane", Body(url: url, lane: lane, docUri: document))
    return (answer.entries, answer.sembleContext)
  }

  /// None for a reader who hasn't turned that on.
  func sharers(of url: String) async throws -> [LinkSharer] {
    struct Answer: Decodable { var sharers: [LinkSharer] }
    let answer: Answer = try await get("/api/v2/following-links/for", ["url": url])
    return answer.sharers
  }
}
