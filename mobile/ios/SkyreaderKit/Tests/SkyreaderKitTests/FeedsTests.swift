import XCTest

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@MainActor
final class FeedsTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_798_000_000)
  private var calendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    calendar.locale = Locale(identifier: "en_US")
    return calendar
  }

  private func post(_ id: String, hoursAgo: Double = 1) -> SitePost {
    SitePost(
      id: id, url: "https://example.com/\(id)", title: id, excerpt: "",
      publishedAt:
        now.milliseconds - hoursAgo * 3_600_000, read: false, hidden: false)
  }

  private func site(_ rkey: String, _ posts: [SitePost], room: Room = .some) -> Site {
    Site(rkey: rkey, kind: .feed, title: rkey, room: room, rules: [], posts: posts)
  }

  private func model(
    _ server: FeedServer, store: LibraryStore? = nil, outbox: Outbox? = nil
  ) async throws -> FeedsModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, transport: server, wait: { _ in })
    let library = LibraryModel(
      client: client, store: try store ?? LibraryStore(path: nil),
      shared: outbox.map { ($0, "did:plc:me") })
    try await library.load()
    let feeds = FeedsModel(library: library)
    await feeds.load()
    return feeds
  }

  private func temporaryOutbox() -> Outbox {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
    return Outbox(folder: folder)
  }

  func testSitesAreDividedByTheirNewestVisiblePost() async {
    var hiding = site("hiding", [post("Open thread 3"), post("old", hoursAgo: 24 * 30)])
    hiding.rules = [.title("open THREAD")]
    var byHand = post("by hand")
    byHand.hidden = true
    let sites = [
      hiding, site("week", [post("w", hoursAgo: 60)]), site("new", [post("n", hoursAgo: 2)]),
      site("newer", [byHand, post("m", hoursAgo: 1.5)]), site("off", [post("o")], room: .none),
      site("empty", []),
    ]
    let marker = now.milliseconds - 10 * 3_600_000
    let groups = sites.grouped(since: marker, now: now, calendar: calendar)
    XCTAssertEqual(groups.map { $0.sites.map(\.rkey) }, [["newer", "new"], ["week"], ["hiding"]])
    XCTAssertEqual(groups.dropFirst().map(\.title), ["Earlier this week", "A while ago"])
    let first = sites.grouped(since: nil, now: now, calendar: calendar)
    XCTAssertEqual(first.map(\.title), ["This week", "A while ago"])
  }

  func testTheHeadingSaysWhenTheLastVisitWas() async throws {
    func title(_ last: String, now: String = "2026-12-27T09:00:00Z") throws -> String? {
      let now = try Date(now, strategy: .iso8601)
      var new = post("new")
      new.publishedAt = now.milliseconds - 1
      let marker = try Date(last, strategy: .iso8601).milliseconds
      return [site("a", [new])].grouped(since: marker, now: now, calendar: calendar).first?.title
    }
    XCTAssertEqual(try title("2026-12-27T07:00:00Z"), "Since earlier today")
    XCTAssertEqual(try title("2026-12-27T01:00:00Z"), "Since last night")
    XCTAssertEqual(try title("2026-12-26T22:00:00Z"), "Since last night")
    XCTAssertEqual(try title("2026-12-26T10:00:00Z"), "Since yesterday")
    XCTAssertEqual(try title("2026-12-24T10:00:00Z"), "Since Thursday")
    XCTAssertEqual(try title("2026-12-01T10:00:00Z"), "Since you were last here")
  }

  func testRules() async throws {
    var short = post("short")
    short.words = 90
    XCTAssertTrue(SiteRule.under(100).hides(short))
    short.words = nil
    XCTAssertFalse(SiteRule.under(100).hides(short), "it may be a long one")
    let json = #"[{"title":"Links"},{"under":300}]"#
    let rules = try JSONDecoder().decode([SiteRule].self, from: Data(json.utf8))
    XCTAssertEqual(rules, [.title("Links"), .under(300)])
    XCTAssertEqual(
      try JSONDecoder().decode([SiteRule].self, from: JSONEncoder().encode(rules)), rules)
    XCTAssertEqual(Room.line.stepped(-1), .line)
    XCTAssertEqual(Room.lots.stepped(1), .lots)
  }

  func testAVisitEndsAfterHalfAnHour() async {
    let minute = 60_000.0
    var visit = FeedsVisit().touched(at: 100 * minute)
    XCTAssertEqual(visit, .init(lastSeen: 100 * minute))
    visit = visit.touched(at: 120 * minute)
    XCTAssertNil(visit.marker)
    visit = visit.touched(at: 200 * minute)
    XCTAssertEqual(visit, .init(marker: 120 * minute, lastSeen: 200 * minute))
  }

  func testWhatTheReaderDoesShowsAtOnceAndIsSentWhenItCanBe() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    let store = try LibraryStore(path: nil)
    let feeds = try await model(server, store: store)
    await feeds.refresh()
    server.isOffline = true
    let one = feeds.sites[0]
    feeds.open(one.posts[0], in: one)
    feeds.hide(one.posts[1], in: one)
    feeds.give(one, .lots)
    XCTAssertTrue(feeds.sites[0].posts[0].read)
    XCTAssertEqual(feeds.sites[0].visiblePosts.map(\.id), ["a"])
    XCTAssertEqual(feeds.sites[0].room, .lots)
    await feeds.refresh()
    XCTAssertEqual(server.changes, [])
    XCTAssertNil(feeds.problem)

    // The app starts again.
    let again = try await model(server, store: store)
    XCTAssertEqual(again.sites, feeds.sites)
    server.isOffline = false
    await again.refresh()
    XCTAssertEqual(
      server.changes, ["POST a read", "POST b hidden", #"PATCH one {"room":3}"#])
    again.hide(one.posts[1], false, in: one)
    await again.refresh()
    XCTAssertEqual(server.changes.last, "DELETE b hidden")
  }

  func testAChangeTheServerWontHaveDoesntHoldUpTheRest() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a")]), site("gone", [])]
    let feeds = try await model(server)
    await feeds.refresh()
    server.missing = ["gone"]
    feeds.give(feeds.sites[1], .line)
    feeds.open(feeds.sites[0].posts[0], in: feeds.sites[0])
    await feeds.refresh()
    XCTAssertEqual(server.changes, ["POST a read"])
  }

  func testTheLastVisitIsSharedBetweenDevices() async throws {
    let server = FeedServer()
    let feeds = try await model(server)
    let hour = 3_600_000.0
    let start = now.milliseconds
    server.visit = .init(marker: start - 50 * hour, lastSeen: start - 2 * hour)
    feeds.look(at: now)
    await feeds.refresh()
    XCTAssertEqual(feeds.visit, .init(marker: start - 2 * hour, lastSeen: start))
    XCTAssertEqual(server.visit, feeds.visit)
    feeds.look(at: now + 60)
    await feeds.refresh()
    XCTAssertEqual(server.visit, .init(marker: start - 2 * hour, lastSeen: start + 60_000))
  }

  func testAPostIsSavedAsWhatItIsWithItsText() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    server.texts = ["a": ("<p>All of it</p>", true), "b": ("A line", false)]
    let feeds = try await model(server, outbox: temporaryOutbox())
    await feeds.refresh()
    let one = feeds.sites[0]
    server.isOffline = true
    XCTAssertTrue(feeds.save(one.posts[0], from: one))
    XCTAssertTrue(feeds.isInQueue(one.posts[0]))
    XCTAssertFalse(feeds.isInQueue(one.posts[1]))
    // Thought better of before it was sent.
    XCTAssertTrue(feeds.save(one.posts[1], from: one))
    feeds.takeOut(one.posts[1])
    XCTAssertFalse(feeds.isInQueue(one.posts[1]))
    await feeds.library.sync()
    server.isOffline = false
    await feeds.library.sync()
    XCTAssertEqual(server.saved.count, 1)
    XCTAssertEqual(server.saved[0]["source"], .string("feed"))
    XCTAssertEqual(server.saved[0]["itemGuid"], .string("a"))
    XCTAssertEqual(server.saved[0]["content"], .string("<p>All of it</p>"))
    XCTAssertTrue(feeds.save(one.posts[1], from: one))
    await feeds.library.sync()
    XCTAssertEqual(server.saved.count, 2)
    XCTAssertNil(server.saved[1]["content"], "only a summary: it’s looked for when it’s opened")
  }

  func testTheTextIsThePagesWhenTheFeedHasOnlyASummary() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    server.texts = ["a": ("A line", false), "b": ("A line", false)]
    server.pages = ["https://example.com/a": "<p>The whole of a long page</p>"]
    let feeds = try await model(server)
    await feeds.refresh()
    let one = feeds.sites[0]
    let whole = await feeds.text(of: one.posts[0], in: one)
    XCTAssertEqual(whole, .html("<p>The whole of a long page</p>"))
    let summary = await feeds.text(of: one.posts[1], in: one)
    XCTAssertEqual(summary, .html("A line"))
    server.isOffline = true
    let kept = await feeds.text(of: one.posts[0], in: one)
    XCTAssertEqual(kept, whole)
    let away = await feeds.text(of: one.posts[1], in: one)
    XCTAssertEqual(away, .unreachable)
  }

  func testOneSiteThatCantBeReadIsLeftOut() async throws {
    let json = #"""
      {"sites": [{"rkey": "a", "kind": "newer"},
        {"rkey": "b", "kind": "feed", "title": "B", "siteUrl": null, "icon": null, "folder": null,
         "room": 2, "rules": [], "posts": []}]}
      """#
    let page = try JSONDecoder().decode(SitesPage.self, from: Data(json.utf8))
    XCTAssertEqual(page.sites.map(\.rkey), ["b"])
  }
}

private final class FeedServer: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  var sites: [Site] = []
  var visit = FeedsVisit()
  var texts: [String: (String, Bool)] = [:]
  var pages: [String: String] = [:]
  var missing: Set<String> = []
  var isOffline = false
  private(set) var changes: [String] = []
  private(set) var saved: [[String: JSONValue]] = []

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (status, body) = try lock.withLock { try answer(request) }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    return (body, response)
  }

  private func answer(_ request: URLRequest) throws -> (Int, Data) {
    if isOffline { throw URLError(.notConnectedToInternet) }
    let url = request.url!
    let method = request.httpMethod!
    func body() throws -> [String: JSONValue] {
      try JSONDecoder().decode([String: JSONValue].self, from: request.httpBody!)
    }
    switch (method, url.path) {
    case ("GET", "/api/sites"): return (200, try JSONEncoder().encode(["sites": sites]))
    case ("GET", "/api/settings"): return (200, try JSONEncoder().encode(["feedsVisit": visit]))
    case ("PUT", "/api/settings"):
      visit = try JSONDecoder().decode([String: FeedsVisit].self, from: request.httpBody!)[
        "feedsVisit"]!
    case (_, "/api/labels"):
      let mark = try body()
      changes.append("\(method) \(mark["itemKey"]!.string!) \(mark["label"]!.string!)")
    case ("PATCH", _):
      let rkey = url.lastPathComponent
      if missing.contains(rkey) { return (404, Data("{}".utf8)) }
      changes.append("PATCH \(rkey) " + String(decoding: request.httpBody!, as: UTF8.self))
    case ("GET", "/api/sites/one/text"):
      let id = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems![0].value!
      let (html, whole) = texts[id]!
      return (
        200, try JSONEncoder().encode(["html": JSONValue.string(html), "whole": .bool(whole)])
      )
    case ("POST", "/api/extract"):
      guard let html = pages[try body()["url"]!.string!] else { return (502, Data("{}".utf8)) }
      return (200, try JSONEncoder().encode(["content": html]))
    case ("POST", "/api/saved"): saved.append(try body())
    case ("GET", "/api/library/sync"):
      let page = LibraryPage(
        full: false, saves: [], collections: [], removedSaves: [], removedCollections: [],
        cursor: "1", more: false)
      return (200, try JSONEncoder().encode(page))
    default: throw URLError(.badURL)
    }
    return (200, Data("{}".utf8))
  }
}
