import Foundation
import XCTest

@testable import SkyreaderKit

@MainActor
final class SharingTests: XCTestCase {
  private let server = FakeServer()
  private var folder: URL!
  private var outbox: Outbox { Outbox(folder: folder) }

  override func setUp() async throws {
    folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  }

  override func tearDown() async throws { try? FileManager.default.removeItem(at: folder) }

  private var client: SkyreaderClient {
    SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
  }

  private func page(_ fields: [String: Any]) -> SharedPage? {
    SharedPage(page: ["url": "https://example.com/x"].merging(fields) { $1 }, did: "did:me")
  }

  func testAPageReadInSafariIsSavedAsItWas() async throws {
    let page = page(["title": "T", "content": "<p>Behind the wall</p>", "wordCount": 3])!
    let first = try await client.save(page)
    XCTAssertEqual(first, .saved)
    let sent = server.posted[0]
    XCTAssertEqual(sent["content"]?.string, "<p>Behind the wall</p>")
    XCTAssertEqual(sent["captureMethod"]?.string, "live-dom")
    XCTAssertEqual(server.requests.map { $0.url!.path }, ["/api/saved"])
    let second = try await client.save(page)
    XCTAssertEqual(second, .wasThere)
    XCTAssertNotNil(page.rkey.wholeMatch(of: /[2-7a-j][2-7a-z]{12}/))
  }

  func testALinkIsReadByTheServerAndSavedEvenIfItCannotBe() async throws {
    server.articles = [
      "https://example.com/x":
        #"{"title":"Read","content":"<p>x</p>","author":null,"finalUrl":"https://example.com/y"}"#
    ]
    let link = SharedPage(URL(string: "https://example.com/x")!, did: "did:me")!
    _ = try await client.save(link)
    XCTAssertEqual(server.posted[0]["title"]?.string, "Read")
    XCTAssertEqual(server.posted[0]["finalUrl"]?.string, "https://example.com/y")
    XCTAssertEqual(server.posted[0]["captureMethod"]?.string, "server")

    server.articles = [:]
    // A page with nothing to read in it is only a link, and so is a Bluesky post.
    _ = try await client.save(page(["title": "Empty", "content": "<div> </div>"])!)
    XCTAssertEqual(server.posted[1]["title"]?.string, "Empty")
    XCTAssertNil(server.posted[1]["content"])
    let post = page(["url": "https://bsky.app/profile/a.b/post/3k", "content": "<p>One</p>"])!
    XCTAssertNil(post.article.content)
    XCTAssertNil(SharedPage(URL(string: "file:///etc/hosts")!, did: "did:me"))
  }

  func testOneSharedOfflineIsSavedWithTheNextSync() async throws {
    let mine = page(["title": "Mine", "content": "<p>x</p>"])!
    var theirs = page(["title": "Theirs", "content": "<p>x</p>"])!
    theirs.did = "did:them"
    try outbox.add(mine)
    try outbox.add(theirs)
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    server.isOffline = true
    await model.sync()
    XCTAssertEqual(model.unsentCount, 1)
    server.isOffline = false
    await model.sync()
    XCTAssertEqual(model.unsentCount, 0)
    XCTAssertEqual(model.library.saves.values.map(\.title), ["Mine"])
    XCTAssertEqual(outbox.pages(for: "did:them"), [theirs])
    outbox.clear(except: "did:them")
    XCTAssertEqual(outbox.pages(for: "did:them").count, 1)
    outbox.clear()
    XCTAssertEqual(outbox.pages(for: "did:them").count, 0)
  }

  func testOneTheServerRefusesIsSaidAndLetGo() async throws {
    try outbox.add(page(["title": "Mine", "content": "<p>x</p>"])!)
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    server.afterAnswering = (
      "/api/library/sync",
      { [server] in server.next = [(403, #"{"error":"url_save_limit_reached"}"#)] }
    )
    await model.sync()
    XCTAssertEqual(
      model.refusal, "“Mine” wasn’t saved. You’ve reached this month’s limit for saving links.")
    XCTAssertEqual(model.unsentCount, 0)
  }
}
