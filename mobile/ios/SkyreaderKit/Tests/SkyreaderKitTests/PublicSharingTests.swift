import Foundation
import XCTest

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@MainActor
final class PublicSharingTests: XCTestCase {
  private var server: FakeServer!
  private var client: SkyreaderClient!
  private var folder: URL!

  override func setUp() async throws {
    server = FakeServer()
    client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    server.answers["GET /api/linkblog/publication"] = (200, linkblog("leaflet"))
    server.answers["GET /api/linkblog/documents/did:plc:me"] = (200, #"{"documents":[]}"#)
    server.answers["GET /api/recommends"] = (200, #"{"recommends":[]}"#)
  }

  override func tearDown() async throws {
    for end in ["", ".sqlite", ".sqlite-wal", ".sqlite-shm"] {
      try? FileManager.default.removeItem(atPath: folder.path + end)
    }
  }

  private func linkblog(_ format: String) -> String {
    #"{"uri":"at://a/b/c","name":"Links","format":"\#(format)","disabled":false}"#
  }

  private func synced(_ save: Save = .sample("a")) async throws -> LibraryModel {
    server.set(save)
    let model = LibraryModel(
      client: client, store: try LibraryStore.open(path: folder.path + ".sqlite"),
      shared: (Outbox(folder: folder), "did:plc:me"))
    try await model.load()
    await model.sync()
    return model
  }

  private func bodies(_ method: String, _ path: String) -> [[String: JSONValue]] {
    server.requests.filter { $0.httpMethod == method && $0.url!.path == path }.map {
      (try? JSONDecoder().decode([String: JSONValue].self, from: $0.httpBody ?? Data())) ?? [:]
    }
  }

  private func needs(
    _ act: PublicAct, _ features: [String], _ run: () async throws -> Void,
    line: UInt = #line
  ) async {
    do {
      try await run()
      XCTFail("It went through", line: line)
    } catch {
      XCTAssertEqual(
        error as? PermissionNeeded, PermissionNeeded(act: act, features: features), line: line)
    }
  }

  private let refused = (403, #"{"error":"scope_upgrade_required","message":"Needs it"}"#)

  // MARK: Recommending

  func testRecommending() async throws {
    var save = Save.sample("a", title: "Salt &amp; light")
    save.itemGuid = "at://did:plc:x/site.standard.document/3k"
    let model = try await synced(save)
    server.answers["POST /api/recommends"] = (200, #"{"recommended":true}"#)
    server.answers["DELETE /api/recommends"] = (200, #"{"recommended":false}"#)
    try await model.recommend(save, true)
    XCTAssertTrue(model.sharing.isRecommended("https://example.com/a/?utm_source=x"))
    XCTAssertEqual(
      bodies("POST", "/api/recommends"),
      [
        [
          "url": .string(save.url), "title": .string("Salt & light"),
          "documentUri": .string(save.itemGuid!),
        ]
      ])
    try await model.recommend(save, false)
    XCTAssertFalse(model.sharing.isRecommended(save.url))
    XCTAssertEqual(bodies("DELETE", "/api/recommends"), [["url": .string(save.url)]])
  }

  func testARecommendThatFailsIsUndone() async throws {
    let model = try await synced()
    server.answers["POST /api/recommends"] = refused
    await needs(.recommend, []) { try await model.recommend(.sample("a"), true) }
    XCTAssertFalse(model.sharing.isRecommended(Save.sample("a").url))
  }

  func testAnOlderAnswerDoesntUndoARecommend() async throws {
    let model = try await synced()
    server.answers["POST /api/recommends"] = (200, "{}")
    server.afterAnswering = (
      path: "/api/recommends", run: { @Sendable in try await model.recommend(.sample("a"), true) }
    )
    await model.loadPublicSharing()
    XCTAssertTrue(model.sharing.isRecommended(Save.sample("a").url))
    await model.loadPublicSharing()
    XCTAssertFalse(model.sharing.isRecommended(Save.sample("a").url), "taken back elsewhere")
  }

  // MARK: The linkblog

  func testSharingToTheLinkblogAndTakingItOff() async throws {
    var save = Save.sample("a")
    save.author = "Ann"
    let model = try await synced(save)
    server.answers["POST /api/linkblog/share"] = (200, "{}")
    server.answers["DELETE /api/linkblog/share/3knew"] = (200, "{}")
    await model.loadPublicSharing()
    XCTAssertEqual(model.sharing.linkblog?.name, "Links")
    XCTAssertFalse(model.sharing.isOnLinkblog(save.url))
    try await model.shareToLinkblog(save, note: " Good \n", rkey: "3knew")
    XCTAssertEqual(
      bodies("POST", "/api/linkblog/share"),
      [
        [
          "rkey": .string("3knew"), "articleUrl": .string(save.url),
          "articleTitle": .string("A title"), "articleAuthor": .string("Ann"),
          "note": .string("Good"),
        ]
      ])
    // The server's list is behind.
    await model.loadPublicSharing()
    XCTAssertTrue(model.sharing.isOnLinkblog(save.url))
    try await model.takeOffLinkblog(save)
    XCTAssertFalse(model.sharing.isOnLinkblog(save.url))
  }

  func testOneThatIsThereIsntSharedAgain() async throws {
    server.answers["GET /api/linkblog/documents/did:plc:me"] = (
      200,
      #"""
      {"documents":[
        {"recordUri":"at://did:plc:me/site.standard.document/3kb",
         "links":[{"uri":"https://example.com/b"}]},
        {"recordUri":"at://did:plc:me/site.standard.document/3ka",
         "skyreaderLinkblog":"https://skyreader.app/linkblog",
         "links":[{"uri":"at://x"},{"uri":"https://example.com/a?utm_source=x"}]}]}
      """#
    )
    let model = try await synced()
    server.answers["DELETE /api/linkblog/share/3ka"] = (200, "{}")
    do {
      try await model.shareToLinkblog(.sample("a"), note: "", rkey: "3knew")
      XCTFail("It went through")
    } catch { XCTAssertEqual(error as? AlreadyOnLinkblog, AlreadyOnLinkblog()) }
    XCTAssertEqual(bodies("POST", "/api/linkblog/share"), [])
    XCTAssertFalse(model.sharing.isOnLinkblog("https://example.com/b"), "another app's")
    try await model.takeOffLinkblog(.sample("a"))
    XCTAssertFalse(model.sharing.isOnLinkblog("https://example.com/a"))
  }

  func testALinkblogOfAnotherAppNeedsItsPermission() async throws {
    server.answers["GET /api/linkblog/publication"] = (200, linkblog("pckt"))
    server.answers["POST /api/linkblog/share"] = refused
    // Though the phone hasn't asked yet where it is.
    let model = try await synced()
    await needs(.linkblog, ["pckt"]) {
      try await model.shareToLinkblog(.sample("a"), note: "", rkey: "3knew")
    }
    XCTAssertFalse(model.sharing.isOnLinkblog(Save.sample("a").url))
  }

  func testAShareWhoseAnswerWasLostIsLookedForFirst() async throws {
    let model = try await synced()
    server.answers["POST /api/linkblog/share"] = (502, "{}")
    try? await model.shareToLinkblog(.sample("a"), note: "", rkey: "3kfirst")
    server.answers["POST /api/linkblog/share"] = (200, "{}")
    listPost("3kfirst")
    do {
      try await model.shareToLinkblog(.sample("a"), note: "", rkey: "3ksecond")
      XCTFail("It went through")
    } catch { XCTAssertEqual(error as? AlreadyOnLinkblog, AlreadyOnLinkblog()) }
    // The same one goes to the same place.
    try await model.shareToLinkblog(.sample("a"), note: "Again", rkey: "3kfirst")
  }

  func testOneTakenOffHereAndSharedAgainElsewhereIsThere() async throws {
    listPost("3kold")
    server.answers["DELETE /api/linkblog/share/3kold"] = (200, "{}")
    let model = try await synced()
    await model.loadPublicSharing()
    try await model.takeOffLinkblog(.sample("a"))
    await model.loadPublicSharing()
    XCTAssertFalse(model.sharing.isOnLinkblog(Save.sample("a").url))
    listPost("3knew")
    await model.loadPublicSharing()
    XCTAssertTrue(model.sharing.isOnLinkblog(Save.sample("a").url))
  }

  private func listPost(_ rkey: String) {
    server.answers["GET /api/linkblog/documents/did:plc:me"] = (
      200,
      #"""
      {"documents":[{"recordUri":"at://did:plc:me/site.standard.document/\#(rkey)",
        "skyreaderLinkblog":"https://skyreader.app/linkblog",
        "links":[{"uri":"https://example.com/a"}]}]}
      """#
    )
  }

  // MARK: Bluesky

  func testPostingQuotesAsImages() async throws {
    let model = try await synced()
    server.answers["POST /api/v2/bluesky/image"] = (200, #"{"blob":{"ref":"x"}}"#)
    server.answers["POST /api/v2/bluesky/post"] = (200, #"{"url":"https://bsky.app/p/1"}"#)
    let save = Save.sample("a")
    let post = model.blueskyPost(about: save, saying: "Hm", quoting: ["One"], asImages: true)
    let image = QuoteImage(data: Data("png".utf8), type: "image/png", width: 2, height: 1)
    let url = try await model.send(post, about: save, images: [image])
    XCTAssertEqual(url.absoluteString, "https://bsky.app/p/1")
    let upload = server.requests.first { $0.url!.path == "/api/v2/bluesky/image" }
    XCTAssertEqual(upload?.value(forHTTPHeaderField: "Content-Type"), "image/png")
    XCTAssertEqual(upload?.httpBody, image.data)
    let body = try XCTUnwrap(bodies("POST", "/api/v2/bluesky/post").first)
    XCTAssertEqual(body["linkText"], .string("example.com/a"))
    XCTAssertNil(body["title"])
    XCTAssertEqual(
      body["images"],
      .array([
        .object([
          "image": .object(["ref": .string("x")]), "alt": .string("Quote from “A title”: One"),
          "aspectRatio": .object(["width": .number(2), "height": .number(1)]),
        ])
      ]))
  }

  func testAPostIsntMadeTwice() async throws {
    let model = try await synced()
    let save = Save.sample("a")
    let post = model.blueskyPost(about: save, saying: "Hm", quoting: [], asImages: true)
    // It may have been made.
    server.answers["POST /api/v2/bluesky/post"] = (503, #"{"error":"timed out"}"#)
    do {
      _ = try await model.send(post, about: save, images: [])
      XCTFail("It went through")
    } catch {}
    XCTAssertEqual(bodies("POST", "/api/v2/bluesky/post").count, 1)
    // This is before anything is done.
    server.answers["POST /api/v2/bluesky/post"] = (200, #"{"url":"https://bsky.app/p/1"}"#)
    server.next = [(503, #"{"error":"session_refresh_pending"}"#)]
    _ = try await model.send(post, about: save, images: [])
    XCTAssertEqual(bodies("POST", "/api/v2/bluesky/post").last?["title"], .string("A title"))
  }

  // MARK: Margin

  private func highlighted(_ fields: [String: JSONValue] = [:]) -> Save {
    var save = Save.sample("a", title: "Salt &amp; light")
    let quote = JSONValue.object(["exact": .string("A quote"), "prefix": .string("Before ")])
    let highlight = ["id": .string("h"), "note": .string("Mine"), "selector": quote]
    save.highlights = [.object(highlight.merging(fields) { $1 })]
    return save
  }

  private func allowMargin() {
    server.answers["POST /api/integrations/margin/notes"] = (
      200, #"{"uri":"at://me/at.margin.note/3knote","rkey":"3knote"}"#
    )
  }

  func testMakingAHighlightPublicAndPrivateAgain() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    try await model.makeHighlights(["h", "gone"], in: "a", public: true)
    await model.sync()
    XCTAssertEqual(
      bodies("POST", "/api/integrations/margin/notes"),
      [
        [
          "source": .string("https://example.com/a"), "title": .string("Salt & light"),
          "exact": .string("A quote"), "prefix": .string("Before "), "note": .string("Mine"),
        ]
      ])
    var highlight = server.save("a")?.highlights[0]
    XCTAssertEqual(highlight?["marginRkey"], .string("3knote"))
    XCTAssertEqual(highlight?["marginUri"], .string("at://me/at.margin.note/3knote"))
    XCTAssertEqual(highlight?["marginNote"], .string("Mine"))
    XCTAssertEqual(server.marginNotes, [:], "its note is there already")

    try await model.makeHighlights(["h"], in: "a", public: true)
    XCTAssertEqual(bodies("POST", "/api/integrations/margin/notes").count, 1, "it's public")

    try await model.makeHighlights(["h"], in: "a", public: false)
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
    highlight = server.save("a")?.highlights[0]
    XCTAssertNil(highlight?["marginRkey"])
    XCTAssertEqual(highlight?["note"], .string("Mine"))
  }

  func testOneJustMadePublicIsKnownBeforeTheLibraryComes() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    try await model.makeHighlights(["h"], in: "a", public: true)
    // Before anything has been sent.
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
    XCTAssertEqual(server.save("a")?.highlights, [])
  }

  func testOneRemovedWhileItsMadePublicIsTakenDown() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    server.afterAnswering = (
      path: "/api/integrations/margin/notes",
      run: { @Sendable in
        await model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
      }
    )
    try await model.makeHighlights(["h"], in: "a", public: true)
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
  }

  func testANoteWrittenWhileItsMadePublicGoesToo() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    let edited = JSONValue.object(["id": .string("h"), "note": .string("Newer")])
    server.afterAnswering = (
      path: "/api/integrations/margin/notes",
      run: { @Sendable in
        await model.perform(.highlight(save: "a", id: "h", edited, fields: ["note"]))
      }
    )
    try await model.makeHighlights(["h"], in: "a", public: true)
    await model.sync()
    XCTAssertEqual(server.marginNotes, ["3knote": "Newer"])
  }

  func testWhatAnotherDeviceDidOnMarginCountsFirst() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    server.set(highlighted(["marginRkey": .string("3kweb")]))
    try await model.makeHighlights(["h"], in: "a", public: true)
    XCTAssertEqual(bodies("POST", "/api/integrations/margin/notes"), [])
    server.set(highlighted(["marginRkey": .string("3knewer")]))
    try await model.makeHighlights(["h"], in: "a", public: false)
    XCTAssertEqual(server.marginNotesDeleted, ["3knewer"])
  }

  func testNothingChangesOnMarginWithoutAConnection() async throws {
    let model = try await synced(highlighted())
    server.isOffline = true
    do {
      try await model.makeHighlights(["h"], in: "a", public: true)
      XCTFail("It went through")
    } catch { XCTAssertTrue(error is URLError) }
  }

  func testAPublicCopyIsTakenDownIfItCantBeKeptTrackOf() async throws {
    let model = try await synced(highlighted())
    allowMargin()
    server.answers["POST /api/library/actions"] = (
      200, #"{"results":[{"ok":false,"error":"Too many"}]}"#
    )
    try await model.makeHighlights(["h"], in: "a", public: true)
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
    XCTAssertNotNil(model.refusal)
  }

  func testOneThatCantBeTakenDownStaysPublic() async throws {
    let model = try await synced(highlighted(["marginRkey": .string("3knote")]))
    server.answers["DELETE /api/integrations/margin/notes/3knote"] = refused
    await needs(.margin, ["margin"]) {
      try await model.makeHighlights(["h"], in: "a", public: false)
    }
    XCTAssertEqual(
      model.library.saves["a"]?.highlights[0]["marginRkey"], .string("3knote"))
  }

  // MARK: Signing in again for a permission

  func testARequestUnderWayGoesOnWithTheNewSession() async throws {
    let model = try await synced()
    server.next = [(401, "{}")]
    server.afterAnswering = (
      path: "/api/recommends", run: { @Sendable [client] in client!.sessionID = "new" }
    )
    server.answers["POST /api/recommends"] = (200, "{}")
    try await model.recommend(.sample("a"), true)
    XCTAssertEqual(
      server.requests.suffix(2).map { $0.value(forHTTPHeaderField: "Authorization") },
      ["Bearer s", "Bearer new"])
    server.next = [(401, "{}")]
    do {
      try await model.recommend(.sample("a"), false)
      XCTFail("It went through")
    } catch { XCTAssertEqual(error as? SkyreaderError, .signedOut) }
  }

  func testSigningInAsksForFeatures() async throws {
    server.answers["GET /api/auth/login"] = (200, #"{"authUrl":"https://pds.test"}"#)
    _ = try await client.signInURL(handle: "a.b", challenge: "c", features: ["margin", "pckt"])
    XCTAssertEqual(
      server.requests.last?.url?.query, "features=margin,pckt&handle=a.b&native_challenge=c")
  }
}
