import XCTest

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@MainActor
final class DiscussionTests: XCTestCase {
  private let server = MentionServer()

  private func discussion(document: String? = nil) -> Discussion {
    Discussion(
      url: "https://example.com/walking", document: document, titles: ["Walking in the woods"],
      client: SkyreaderClient(
        baseURL: URL(string: "https://api.example")!, sessionID: "s", transport: server,
        wait: { _ in await Task.yield() }))
  }

  func testTheCountComesFirstAndPeopleOnlyWhenWanted() async {
    server.counts = [#"{"total": 3, "lanes": [\#(lane("bluesky", 2)), \#(lane("margin", 1))]}"#]
    let discussion = discussion()
    discussion.findCount()
    await discussion.settle()
    XCTAssertEqual(discussion.count, 3)
    XCTAssertEqual(server.asked, ["mentions"])
    XCTAssertFalse(discussion.isLoading)

    server.people = [
      "bluesky": """
      [{"did": "did:plc:a", "handle": "a.example", "note": "Quiet", "likeCount": 1,
        "createdAt": "2026-12-02T00:00:00.000Z", "url": "https://bsky.app/a"},
       {"did": "did:plc:b", "displayName": "Bea", "note": "Loud", "likeCount": 9,
        "createdAt": "2026-12-01T00:00:00Z", "url": "javascript:alert(1)"}]
      """,
      "margin": """
      [{"did": "did:plc:c", "handle": "c.example", "verb": "highlighted", "quote": "A passage",
        "collections": [], "likeCount": null}]
      """,
    ]
    discussion.open()
    XCTAssertTrue(discussion.isLoading)
    await discussion.settle()
    XCTAssertFalse(discussion.isLoading)
    XCTAssertEqual(discussion.said.map(\.name), ["Bea", "@a.example", "@c.example"])
    XCTAssertEqual(discussion.said.map(\.verb), ["posted", "posted", "highlighted"])
    XCTAssertNil(discussion.said[0].url, "only a web page can be opened")
    XCTAssertNotNil(discussion.said[0].date)
    XCTAssertEqual(discussion.count, 3)
    XCTAssertEqual(
      Set(server.asked), ["mentions", "bluesky", "margin", "semble", "following-links"])

    // Asked once.
    let asked = server.asked.count
    discussion.open()
    await discussion.settle()
    XCTAssertEqual(server.asked.count, asked)
  }

  func testPeopleTheReaderFollowsLead() async {
    server.counts = [#"{"total": 2, "lanes": [\#(lane("bluesky", 2))]}"#]
    server.people["bluesky"] = """
      [{"did": "did:plc:a", "handle": "a.example", "note": "Loved by all", "likeCount": 900},
       {"did": "did:plc:b", "handle": "b.example", "note": "From a friend", "likeCount": 0}]
      """
    server.sharers = """
      [\(sharer("b", "post", "From a friend", 1)), \(sharer("d", "repost", "Not their words", 3)),
       \(sharer("d", "post", "Again", 2)), \(sharer("e", "quote", "Yes, this", 2))]
      """
    let discussion = discussion()
    discussion.open()
    await discussion.settle()
    XCTAssertEqual(discussion.said.map(\.did), ["did:plc:e", "did:plc:b", "did:plc:a"])
    XCTAssertEqual(discussion.said.map(\.isFollowed), [true, true, false])
    XCTAssertEqual(
      discussion.said[0].url?.absoluteString, "https://bsky.app/profile/did:plc:e/post/3k")
    XCTAssertEqual(discussion.linked.map(\.verb), ["reposted"])
    XCTAssertNil(discussion.linked[0].words)
    XCTAssertEqual(discussion.count, 4, "with the two the network couldn't find")
  }

  func testThoseWhoOnlyPassedItOnAreApartAndOnce() async {
    server.counts = [#"{"total": 3, "lanes": [\#(lane("bluesky", 3)), \#(lane("semble", 1))]}"#]
    server.people = [
      "bluesky": """
      [{"did": "did:plc:bot", "note": "Walking in the woods https://example.com/walking", "url": "https://bsky.app/1"},
       {"did": "did:plc:bot", "note": "https://example.com/walking", "url": "https://bsky.app/2"},
       {"did": "did:plc:a", "note": "Walking in the woods: read this one slowly"}]
      """,
      "semble": #"[{"did": "did:plc:s", "collections": [{"name": "Trees", "url": null}]}]"#,
    ]
    server.notes = """
      [{"id": "1", "text": "On its own", "author": {"did": "did:plc:n", "handle": "n.example"}}]
      """
    let discussion = discussion()
    discussion.open()
    await discussion.settle()
    XCTAssertEqual(discussion.said.map(\.did), ["did:plc:n", "did:plc:a", "did:plc:s"])
    XCTAssertEqual(discussion.said[1].words, "read this one slowly")
    XCTAssertEqual(discussion.said[2].collections, ["Trees"])
    XCTAssertEqual(discussion.linked.map(\.did), ["did:plc:bot"])
  }

  func testAskedAgainWhileTheServerIsStillLooking() async {
    server.counts = [
      #"{"total": 0, "lanes": [], "pending": true}"#,
      #"{"total": 1, "lanes": [\#(lane("bluesky", 1))], "pending": true}"#,
      #"{"total": 2, "lanes": [\#(lane("bluesky", 1)), \#(lane("leaflet", 1)), \#(lane("future", 4))]}"#,
    ]
    server.people = [
      "bluesky": #"[{"did": "did:plc:a", "note": "One"}]"#,
      "leaflet": #"[{"did": "did:plc:b", "note": "Two"}]"#,
    ]
    let discussion = discussion(document: "at://did:plc:w/site.standard.document/1")
    discussion.open()
    XCTAssertNil(discussion.count)
    await discussion.settle()
    XCTAssertEqual(server.asked.count { $0 == "mentions" }, 3)
    XCTAssertEqual(discussion.said.count, 2, "the one found late too")
    XCTAssertTrue(server.bodies.allSatisfy { $0.contains("site.standard.document") })
  }

  func testNobodyIsntTheSameAsNoAnswer() async {
    server.counts = [#"{"total": 0, "lanes": []}"#]
    let quiet = discussion()
    quiet.open()
    await quiet.settle()
    XCTAssertEqual(quiet.count, 0)
    XCTAssertFalse(quiet.hasFailed)

    server.isOffline = true
    let offline = discussion()
    offline.open()
    await offline.settle()
    XCTAssertNil(offline.count)
    XCTAssertTrue(offline.hasFailed)

    server.isOffline = false
    server.counts = [#"{"total": 1, "lanes": [\#(lane("bluesky", 1))]}"#]
    server.people["bluesky"] = #"[{"did": "did:plc:a", "note": "Here"}]"#
    offline.open(retrying: true)
    await offline.settle()
    XCTAssertFalse(offline.hasFailed)
    XCTAssertEqual(offline.said.map(\.words), ["Here"])
  }

  func testWhatFailedIsOnlyAskedAgainWhenTheReaderSaysSo() async {
    server.counts = [#"{"total": 9, "lanes": [\#(lane("bluesky", 9))]}"#]
    server.people["bluesky"] = #"[{"did": "did:plc:b", "note": "Here"}, {"did": ""}, {"did": ""}]"#
    server.sharers = "[\(sharer("b", "post", "Here", 1))]"
    server.failing = ["bluesky", "following-links"]
    let discussion = discussion()
    for _ in 0..<3 {
      discussion.open()
      await discussion.settle()
    }
    XCTAssertTrue(discussion.hasFailed)
    XCTAssertEqual(server.asked.count { $0 == "bluesky" }, 1)

    server.failing = []
    discussion.open(retrying: true)
    await discussion.settle()
    XCTAssertEqual(discussion.said.map(\.isFollowed), [true])
    XCTAssertEqual(discussion.linked.map(\.name), ["Someone", "Someone"])
    XCTAssertEqual(discussion.unlisted, 6)
    XCTAssertEqual(server.asked.count { $0 == "semble" }, 1, "it had answered")
  }

  func testOnlyWhatHasAPageOnTheWebHasOne() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let model = LibraryModel(
      client: SkyreaderClient(baseURL: folder, transport: server),
      store: try LibraryStore(path: folder.appendingPathComponent("l.sqlite").path))
    var save = Save.sample("a")
    XCTAssertNotNil(model.discussion(of: save))
    save.url = "upload:123"
    XCTAssertNil(model.discussion(of: save))
  }

  private func lane(_ name: String, _ count: Int) -> String {
    #"{"lane": "\#(name)", "label": "", "count": \#(count), "capped": false}"#
  }

  private func sharer(_ name: String, _ kind: String, _ text: String, _ at: Int) -> String {
    """
    {"did": "did:plc:\(name)", "handle": "\(name).example", "name": null, "avatar": null,
     "kind": "\(kind)", "postUri": "at://did:plc:\(name)/app.bsky.feed.post/3k",
     "text": "\(text)", "sharedAt": \(at)000}
    """
  }
}

private final class MentionServer: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  /// One after another, and then the last again.
  var counts: [String] = []
  var people: [String: String] = [:]
  var notes = "[]"
  var sharers = "[]"
  var isOffline = false
  /// These answer that they can't.
  var failing: Set<String> = []
  private(set) var asked: [String] = []
  private(set) var bodies: [String] = []

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let answer = try lock.withLock { () throws -> String in
      if isOffline { throw URLError(.notConnectedToInternet) }
      if let body = request.httpBody { bodies.append(String(decoding: body, as: UTF8.self)) }
      switch request.url!.path {
      case "/api/v2/mentions":
        asked.append("mentions")
        return #"{"items": [\#(counts.count > 1 ? counts.removeFirst() : counts[0])]}"#
      case "/api/v2/mention-lane":
        let body = try JSONDecoder().decode([String: String].self, from: request.httpBody!)
        let lane = body["lane"]!
        asked.append(lane)
        if failing.contains(lane) { return "" }
        let context = lane == "semble" ? #", "sembleContext": {"notes": \#(notes)}"# : ""
        return #"{"entries": \#(people[lane] ?? "[]")\#(context)}"#
      default:
        asked.append("following-links")
        if failing.contains("following-links") { return "" }
        return #"{"scopeRequired": false, "sharers": \#(sharers)}"#
      }
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: answer.isEmpty ? 503 : 200, httpVersion: nil, headerFields: nil
    )!
    return (Data(answer.utf8), response)
  }
}
