import Foundation
import XCTest

@testable import SkyreaderKit

final class ClientTests: XCTestCase {
  private let server = FakeServer()
  private var client: SkyreaderClient {
    SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "abc", transport: server,
      wait: { _ in })
  }

  func testSendsTheSession() async throws {
    server.next = [(200, #"{"did":"did:plc:a","handle":"a.test","tier":"free"}"#)]
    let account = try await client.account()
    XCTAssertEqual(account, Account(did: "did:plc:a", handle: "a.test"))
    XCTAssertEqual(
      server.requests[0].value(forHTTPHeaderField: "Authorization"), "Bearer abc")
  }

  func testWaitsWhileTheServerRefreshesTheSession() async throws {
    server.next = [
      (503, #"{"retryable":true}"#), (503, #"{"retryable":true}"#),
      (200, #"{"did":"did:plc:a","handle":"a.test"}"#),
    ]
    _ = try await client.account()
    XCTAssertEqual(server.requests.count, 3)

    server.next = Array(
      repeating: (503, #"{"error":"session_refresh_pending","retryable":true}"#), count: 5)
    await expect(.http(status: 503, message: "session_refresh_pending"))

    let asked = server.requests.count
    server.next = [(503, #"{"error":"Atmosphere unavailable"}"#)]
    await expect(.http(status: 503, message: "Atmosphere unavailable"))
    XCTAssertEqual(server.requests.count, asked + 1, "only when it says so")
  }

  func testErrors() async {
    server.next = [(401, "{}")]
    await expect(.signedOut)
    server.next = [(403, #"{"error":"Not now"}"#)]
    await expect(.http(status: 403, message: "Not now"))
    server.next = [(502, "<html>")]
    await expect(.http(status: 502, message: nil))
    server.next = [(200, "<html>")]
    await expect(.unreadable)
  }

  func testDeletingTheAccount() async throws {
    server.next = [(200, #"{"success":true}"#)]
    try await client.deleteAccount()
    let request = server.requests[0]
    XCTAssertEqual(request.httpMethod, "POST")
    XCTAssertEqual(request.url?.path, "/api/account/delete")
    XCTAssertEqual(
      try JSONDecoder().decode([String: String].self, from: request.httpBody!),
      ["confirm": "DELETE"])
  }

  func testAPlanThatEndedWithoutTheAccountIsSaidAtOnce() async {
    server.next = [(503, #"{"error":"plan_ended"}"#), (500, "{}")]
    do {
      try await client.deleteAccount()
      XCTFail("It worked")
    } catch {
      XCTAssertEqual(
        error as? SkyreaderError, .http(status: 503, message: SkyreaderClient.planEnded))
    }
    XCTAssertEqual(server.requests.count, 1)
  }

  private func expect(_ wanted: SkyreaderError, line: UInt = #line) async {
    do {
      _ = try await client.account()
      XCTFail("It worked", line: line)
    } catch {
      XCTAssertEqual(error as? SkyreaderError, wanted, line: line)
    }
  }

  func testSignInURL() async throws {
    server.next = [(200, #"{"authUrl":"https://bsky.social/oauth/authorize?a=b&c=d"}"#)]
    let url = try await client.signInURL(handle: "a.test", challenge: "xyz")
    XCTAssertEqual(url.absoluteString, "https://bsky.social/oauth/authorize?a=b&c=d")
    XCTAssertEqual(server.requests[0].url?.query, "handle=a.test&native_challenge=xyz")
  }

  func testSignInCallback() {
    func parse(_ url: String) -> SignInCallback? { SignInCallback(URL(string: url)!) }
    XCTAssertEqual(parse("skyreader://auth/callback?code=abc"), .code("abc"))
    XCTAssertEqual(
      parse("skyreader://auth/callback?error=Try%20later"), .failed("Try later"))
    XCTAssertNil(parse("skyreader://auth/callback"))
    XCTAssertNil(parse("https://auth/callback?code=abc"))
  }

  func testLists() throws {
    var library = Library()
    var old = Save.sample("a", savedAt: "2026-01-01T00:00:00.000Z")
    old.shelved = true
    old.collections = ["trees"]
    old.progress = .init(paragraphIndex: 4, totalParagraphs: 10, lastReadAt: 5)
    var new = Save.sample("b", savedAt: "2026-02-01T00:00:00.000Z")
    new.shelved = true
    var archived = Save.sample("c", savedAt: "2026-03-01T00:00:00.000Z")
    archived.archivedAt = 5
    var book = Save.sample("d", savedAt: "2025-01-01T00:00:00.000Z")
    book.contentType = "epub"
    book.shelved = true
    book.archivedAt = 9
    for save in [old, new, archived, book] { library.saves[save.rkey] = save }
    XCTAssertEqual(library.inbox.map(\.rkey), ["b", "a"])
    XCTAssertEqual(library.shelf.map(\.rkey), ["a", "c", "b", "d"], "everything")
    XCTAssertEqual(library.shelf.only(.toRead).map(\.rkey), ["a", "b"])
    XCTAssertEqual(library.shelf.only(.done).map(\.rkey), ["d", "c"], "the last one done first")
    XCTAssertEqual(library.kept.map(\.rkey), ["b"], "by hand, and in no collection")

    // Unfiled, only the server knows whether it was put there by hand too.
    library.collections["trees"] = ShelfCollection(
      id: "trees", name: "Trees", description: nil, position: 0, pinned: false, saves: ["a"])
    var emptied = library
    emptied.apply(Action(.deleteCollection(id: "trees"), at: 10))
    XCTAssertEqual(emptied.kept.map(\.rkey), ["b"])
    library.apply(Action(.collect(collection: "trees", save: "a", on: false), at: 10))
    XCTAssertEqual(library.kept.map(\.rkey), ["b"])
    old.collections = []
    library.take(
      LibraryPage(
        full: false, saves: [old], collections: [], removedSaves: [], removedCollections: [],
        cursor: "", more: false))
    XCTAssertEqual(library.kept.map(\.rkey), ["b", "a"])
    XCTAssertEqual(old.fractionRead, 0.5)
    XCTAssertEqual(
      Save.sample("d", title: "Salt &amp; &#8220;light&#x201d; &nope;").displayTitle,
      "Salt & “light” &nope;")
  }
}
