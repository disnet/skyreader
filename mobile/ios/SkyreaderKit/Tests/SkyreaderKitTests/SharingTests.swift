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
    let link = SharedPage("https://example.com/x", did: "did:me")!
    _ = try await client.save(link)
    XCTAssertEqual(server.posted[0]["title"]?.string, "Read")
    XCTAssertEqual(server.posted[0]["finalUrl"]?.string, "https://example.com/y")
    XCTAssertEqual(server.posted[0]["captureMethod"]?.string, "server")

    server.articles = [:]
    // A page with nothing to read in it is only a link.
    _ = try await client.save(page(["title": "Empty", "content": "<div> </div>"])!)
    XCTAssertEqual(server.posted[1]["title"]?.string, "Empty")
    XCTAssertNil(server.posted[1]["content"])
    XCTAssertNil(SharedPage("file:///etc/hosts", did: "did:me"))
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
      model.refusal,
      "“Mine” wasn’t saved. You’ve reached this month’s limit for saving links. It starts over on the 1st."
    )
    XCTAssertEqual(model.unsentCount, 0)
  }

  func testALinkInATextIsSavedOnceWithWhereItIsFrom() async throws {
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    let source = Save.sample("source", savedAt: "2026-12-01T00:00:00.000Z")
    let link = "https://Example.com/walks/?utm_source=a&p=1#notes"
    server.isOffline = true
    XCTAssertTrue(model.save(link, called: "a history of walks", from: source))
    XCTAssertTrue(model.save(link, called: "a history of walks", from: source))
    XCTAssertEqual(outbox.pages(for: "did:me").count, 1)
    XCTAssertFalse(model.save("mailto:a@b.c", called: "", from: source))
    XCTAssertNil(model.save(of: link))

    server.isOffline = false
    await model.sync()
    XCTAssertEqual(server.posted.count, 1)
    let sent = server.posted[0]
    XCTAssertEqual(sent["url"]?.string, link)
    XCTAssertEqual(sent["title"]?.string, "a history of walks")
    XCTAssertEqual(sent["savedFromUrl"]?.string, source.url)
    XCTAssertNotNil(model.save(of: "https://example.com/walks?p=1"))
    XCTAssertNil(model.save(of: "https://example.com/walks?p=2"))
  }

  func testALinkGoesOnTheDeskOnceItIsSaved() async throws {
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    let source = Save.sample("source", savedAt: "2026-12-01T00:00:00.000Z")
    server.set(source)
    await model.sync()
    model.changeDesk { $0.put("source") }
    server.isOffline = true
    XCTAssertTrue(model.putOnDesk("https://example.com/walks", called: "", from: source))
    await model.sync()
    XCTAssertEqual(model.desk.pieces, ["source"])
    XCTAssertEqual(model.desk.awaited.count, 1)

    server.isOffline = false
    await model.sync()
    XCTAssertEqual(model.desk.awaited, [])
    let walks = try XCTUnwrap(model.save(of: "https://example.com/walks"))
    XCTAssertEqual(model.onDesk(around: "source").map(\.rkey), ["source", walks.rkey])

    // A shortened link, to a page that was there under its own address.
    var there = Save.sample("there")
    there.url = "https://example.com/there"
    server.set(there)
    await model.sync()
    server.afterAnswering = (
      "/api/library/sync",
      { [server] in
        server.next = [(502, "{}"), (409, #"{"error":"Article already saved","rkey":"there"}"#)]
      }
    )
    XCTAssertTrue(model.putOnDesk("https://sho.rt/x", called: "", from: source))
    await model.sync()
    XCTAssertEqual(model.save(of: "https://sho.rt/x")?.rkey, "there")
    XCTAssertEqual(model.desk.pieces, ["source", walks.rkey, "there"])
  }

  func testALinkKeepsItsSpelling() {
    for (link, url) in [
      ("https://a.b/x?q=x%2By|z", "https://a.b/x?q=x%2By%7Cz"),
      ("https://a.b/%E2%9C%93?f[x]=a%20b#[1]", "https://a.b/%E2%9C%93?f%5Bx%5D=a%20b#%5B1%5D"),
      ("https://[::1]:80/x", "https://[::1]:80/x"), ("mailto:a@b.c", "mailto:a@b.c"),
    ] { XCTAssertEqual(URL.ofLink(link)?.absoluteString, url) }
    XCTAssertEqual(
      pageKey("https://x.substack.com/p/a?r=1&si=2"), pageKey("https://x.substack.com/p/a"))
    XCTAssertNotEqual(pageKey("https://a.b/?q=c%2B%2B"), pageKey("https://a.b/?q=c++"))
    XCTAssertEqual(pageKey("https://a.b/"), pageKey("https://a.b"))
    XCTAssertNil(pageKey(""))
  }

  func testTheServerReadsABlueskyThreadIfItCan() async throws {
    let url = "https://bsky.app/profile/a.b/post/3k"
    let post = page(["url": url, "content": "<p>One</p>"])!
    _ = try await client.save(post)
    server.articles = [url: #"{"content":"<p>One</p><p>Two</p>"}"#]
    _ = try await client.save(post)
    XCTAssertEqual(
      server.posted.map { $0["content"]?.string }, ["<p>One</p>", "<p>One</p><p>Two</p>"])
  }

  func testAnAddressIsSentAsTheBrowserSpellsIt() async throws {
    let url = "https://example.com/caf%C3%A9_[x]|y?u=https%3A%2F%2Fa.b"
    _ = try await client.save(page(["url": url, "content": "<p>x</p>"])!)
    XCTAssertEqual(server.posted[0]["url"]?.string, url)
  }

  func testAPassingRefusalToReadKeepsALinkForLater() async throws {
    server.next = [(429, "{}")]
    do {
      _ = try await client.save(SharedPage("https://example.com/x", did: "did:me")!)
      XCTFail("Saved with no text")
    } catch SkyreaderError.http(status: 429, _) {}
    server.next = [(403, #"{"error":"scope_upgrade_required"}"#)]
    do {
      _ = try await client.save(page(["content": "<p>x</p>"])!)
      XCTFail("Let go")
    } catch SkyreaderError.http(status: 403, _) {}
  }

  func testOneInTroubleHoldsNoOtherUpAndEveryRefusalIsSaid() async throws {
    let pages = ["A", "B", "C", "D"].map { page(["title": $0, "content": "<p>x</p>"])! }
    for (index, one) in pages.enumerated() {
      var one = one
      one.rkey = "3k\(index)"
      if index == 3 { one.sending = .now }
      try outbox.add(one)
    }
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    server.afterAnswering = (
      "/api/library/sync",
      { [server] in
        let full = (403, #"{"error":"url_save_limit_reached"}"#)
        server.next = [(502, "{}"), full, full]
      }
    )
    await model.sync()
    XCTAssertEqual(outbox.pages(for: "did:me").map(\.article.title), ["A", "D"])
    XCTAssertTrue(model.refusal!.contains("“B”") && model.refusal!.contains("“C”"))
  }
}
