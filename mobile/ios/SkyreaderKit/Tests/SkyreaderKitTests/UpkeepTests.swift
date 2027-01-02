import Foundation
import XCTest

@testable import SkyreaderKit

@MainActor
final class UpkeepTests: XCTestCase {
  private let server = FakeServer()
  private var folder: URL!
  private var outbox: Outbox { Outbox(folder: folder.appendingPathComponent("outbox")) }

  override func setUp() async throws {
    folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  }

  override func tearDown() async throws { try? FileManager.default.removeItem(at: folder) }

  private func open() async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let model = LibraryModel(
      client: client, store: try LibraryStore(path: nil), shared: (outbox, "did:me"))
    try await model.load()
    await model.sync()
    return model
  }

  private func file(_ name: String, _ text: String = "bytes") throws -> URL {
    let url = folder.appendingPathComponent(name)
    try Data(text.utf8).write(to: url)
    return url
  }

  private var waitingFiles: [String] {
    ((try? FileManager.default.contentsOfDirectory(
      atPath: folder.appendingPathComponent("outbox").path)) ?? []).sorted()
  }

  // MARK: Several at once

  func testTheSameIsDoneToEachAndUndone() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c"))
    let model = try await open()
    model.changeDesk {
      $0.put("a")
      $0.put("c")
    }
    XCTAssertEqual(model.perform(.archive(save: "", true), toAll: ["a", "b"]), 0)
    XCTAssertEqual(model.library.inbox.map(\.rkey), ["c"])
    XCTAssertEqual(model.desk.pieces, ["c"])
    await model.sync()
    // With the two that were pinned.
    XCTAssertEqual(server.batches.map(\.count), [4])
    XCTAssertTrue(server.save("b")!.isArchived)
    model.perform(.archive(save: "", false), toAll: ["a", "b"])
    model.perform(.delete(save: ""), toAll: ["b", "c"])
    XCTAssertEqual(model.library.inbox.map(\.rkey), ["a"])
    await model.sync()
    XCTAssertNil(server.save("c"))
    XCTAssertEqual(model.unsentCount, 0)
  }

  func testWhatIsDeletedIsHeldUntilItCanNoLongerBeUndone() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c"))
    let model = try await open()
    model.changeDesk {
      $0.put("a")
      $0.lay("b")
    }
    XCTAssertEqual(model.desk.pieces, ["b", "a"])
    let first = try XCTUnwrap(model.delete(["b"]))
    XCTAssertNil(model.library.saves["b"])
    XCTAssertEqual(model.desk.pieces, ["a"])
    // What else is done goes on being sent.
    model.perform(.archive(save: "c", true))
    await model.sync()
    XCTAssertNotNil(server.save("b"))
    XCTAssertTrue(server.save("c")!.isArchived)
    XCTAssertNil(model.library.saves["b"], "nor does a sync bring it back")
    XCTAssertEqual(model.unsentCount, 1)

    server.isOffline = true
    model.undo(first)
    XCTAssertEqual(model.library.saves["b"], server.save("b"))
    XCTAssertEqual(model.desk.pieces, ["b", "a"])
    XCTAssertEqual(model.desk.loose, "b")
    XCTAssertEqual(model.unsentCount, 0)
    server.isOffline = false

    let second = try XCTUnwrap(model.delete(["a", "b"]))
    model.finish(second)
    await model.sync()
    XCTAssertNil(server.save("a"))
    XCTAssertNil(server.save("b"))
    model.undo(second)
    XCTAssertNil(model.library.saves["a"], "it’s too late")
  }

  func testWhatWasHeldWhenTheAppClosedIsSentWhenItOpens() async throws {
    server.set(.sample("a"))
    let path = folder.appendingPathComponent("library.sqlite").path
    func open() async throws -> LibraryModel {
      let client = SkyreaderClient(
        baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
        wait: { _ in })
      let model = LibraryModel(client: client, store: try LibraryStore.open(path: path))
      try await model.load()
      return model
    }
    let model = try await open()
    await model.sync()
    XCTAssertNotNil(model.delete(["a"]))
    await model.sync()
    XCTAssertNotNil(server.save("a"))
    let again = try await open()
    XCTAssertNil(again.library.saves["a"])
    await again.sync()
    XCTAssertNil(server.save("a"))
  }

  func testALinkAddedAgainWhileItsDeleteIsHeldIsKeptEitherWay() async throws {
    let link = "https://www.example.com/x"
    for isUndone in [true, false] {
      let model = try await open()
      XCTAssertTrue(model.save(link))
      await model.sync()
      let old = try XCTUnwrap(model.save(of: link)?.rkey)
      let deletion = try XCTUnwrap(model.delete([old]))
      await model.sync()
      XCTAssertTrue(model.save(link))
      await model.sync()
      XCTAssertEqual(model.coming, ["example.com/x"], "it waits")
      if isUndone {
        // As the server answers while it has the page.
        server.answers["POST /api/saved"] = (409, #"{"error":"already_saved","rkey":"\#(old)"}"#)
        model.undo(deletion)
      } else {
        model.finish(deletion)
      }
      await model.sync()
      await model.sync()
      let now = try XCTUnwrap(model.save(of: link)?.rkey)
      XCTAssertEqual(now == old, isUndone)
      XCTAssertNotNil(server.save(now))
      XCTAssertEqual(model.coming, [])
      server.answers = [:]
    }
  }

  func testWhatWasDeletedKeepsItsPicturesWhileItCanComeBack() async throws {
    server.set(.sample("a"))
    let model = try await open()
    try model.store.keep(Picture(data: Data("p".utf8), type: "image/png"), "x", in: "a")
    let deletion = try XCTUnwrap(model.delete(["a"]))
    await model.sync()
    XCTAssertNotNil(try model.store.picture("x", in: "a"))
    model.finish(deletion)
    await model.sync()
    XCTAssertNil(try model.store.picture("x", in: "a"))
  }

  func testWhatBacksTheSavesIsAskedFor() async throws {
    let model = try await open()
    for (body, isBacked) in [
      (#"{"feedsVisit":{}}"#, nil), (#"{"backing":{"provider":"skyreader"}}"#, false),
      (#"{"backing":{"provider":"margin","collectionUri":"at://x"}}"#, true),
    ] as [(String, Bool?)] {
      server.answers["GET /api/settings"] = (200, body)
      await model.learnBacking()
      XCTAssertEqual(model.isBacked, isBacked)
    }
    server.isOffline = true
    await model.learnBacking()
    XCTAssertNil(model.isBacked, "it may have changed since")
  }

  func testThoseWithNoRoomAreCountedAndTheRestDone() async throws {
    var full = Save.sample("full")
    full.tags = (1...10).map(String.init)
    server.set(full, .sample("a"))
    let model = try await open()
    XCTAssertEqual(model.perform(.tag(save: "", "x", on: true), toAll: ["full", "a"]), 1)
    XCTAssertEqual(model.library.saves["a"]?.tags, ["x"])
    XCTAssertEqual(model.library.saves["full"]?.tags.count, 10)
  }

  func testAsOneTheyHaveWhatAllOfThemHave() {
    var (a, b) = (Save.sample("a"), Save.sample("b"))
    a.tags = ["x", "y"]
    b.tags = ["z", "y"]
    a.collections = ["1"]
    XCTAssertEqual([a, b].asOne?.tags, ["y"])
    XCTAssertEqual([a, b].asOne?.collections, [])
    XCTAssertEqual([a].asOne, a)
    XCTAssertNil([Save]().asOne)
    XCTAssertEqual([a, b].tagged(["x", "z"]).map(\.rkey), ["a", "b"])
    XCTAssertEqual([a, b].tagged(["x"]).map(\.rkey), ["a"])
    XCTAssertEqual([a, b].tagged([]).count, 2)
    XCTAssertEqual([a, b].tagsUsed, [("x", 1), ("y", 2), ("z", 1)].map(Tag.init))
  }

  // MARK: Adding

  func testALinkIsFoundInWhatWasPasted() {
    for (text, link) in [
      (" https://a.b/c?d#e\n", "https://a.b/c?d#e"), ("A title\nHTTP://a.b/c", "HTTP://a.b/c"),
      ("example.com", "https://example.com"),
      ("See https://a.b/c.", "https://a.b/c"), ("“https://a.b/c”", "https://a.b/c"),
      ("(https://a.b/c).", "https://a.b/c"), ("https://a.b/x_(y)", "https://a.b/x_(y)"),
      ("3.14", nil), ("12.30pm", nil), ("a.co:8080/x", "https://a.co:8080/x"),
      ("www.a.co/x y", nil),
      ("a.co/x?y=http", "https://a.co/x?y=http"), ("", nil), ("words", nil), ("me@a.co", nil),
      ("3.", nil), ("mailto:me@a.co", nil),
    ] { XCTAssertEqual(SharedPage.address(in: text), link) }
  }

  func testALinkAddedWaitsForAConnection() async throws {
    let model = try await open()
    server.isOffline = true
    XCTAssertTrue(model.save("https://www.example.com/x"))
    XCTAssertEqual(model.coming, ["example.com/x"])
    await model.sync()
    XCTAssertEqual(model.coming, ["example.com/x"])
    server.isOffline = false
    await model.sync()
    XCTAssertEqual(model.coming, [])
    XCTAssertNotNil(model.save(of: "https://www.example.com/x"))
  }

  func testAPageIsLookedAtBeforeItIsSaved() async throws {
    let model = try await open()
    let link = "https://www.example.com/x"
    server.refusedArticle = #"{"error":"No","blocked":true}"#
    do {
      _ = try await model.look(at: link)
      XCTFail()
    } catch { XCTAssertEqual(error as? SkyreaderError, .blocked) }
    XCTAssertTrue(model.save("https://www.example.com/closed"))
    await model.sync()
    XCTAssertNotNil(model.save(of: "https://www.example.com/closed"), "it can still be saved")
    server.articles[link] = #"{"title":"Ferns","content":"<p>Unroll</p>","wordCount":900}"#
    let page = try await model.look(at: link)
    XCTAssertEqual(page.title, "Ferns")
    XCTAssertNil(model.save(of: link))
    XCTAssertTrue(model.save(link, called: "On ferns, and how they unroll"))
    XCTAssertEqual(model.coming, ["On ferns, and how they unroll"])
    server.isOffline = true
    do {
      _ = try await model.look(at: link)
      XCTFail()
    } catch { XCTAssertTrue(error is URLError) }
  }

  func testAFileIsKeptUntilItIsSent() async throws {
    let model = try await open()
    server.isOffline = true
    let original = try file("On bark & more.pdf")
    await model.add(files: [original])
    try FileManager.default.removeItem(at: original)
    XCTAssertEqual(model.coming, ["On bark & more"])
    XCTAssertEqual(model.unsentCount, 1)
    outbox.clear(except: "did:me")
    XCTAssertEqual(waitingFiles.count, 2)

    server.isOffline = false
    await model.sync()
    await model.sendingFiles?.value
    XCTAssertEqual(server.uploads.map(\.name), ["On bark & more.pdf"])
    XCTAssertEqual(server.uploads.map(\.bytes), [Data("bytes".utf8)])
    let request = server.requests.first { $0.url!.path == "/api/saved/pdf" }!
    XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/pdf")
    XCTAssertEqual(model.library.inbox.map(\.title), ["From the file"])
    XCTAssertEqual(waitingFiles, [])
    XCTAssertNil(model.refusal)
  }

  func testWhatIsNotAFileToReadIsSaidAtOnce() async throws {
    let model = try await open()
    let folder = folder.appendingPathComponent("Folder.epub")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let large = try file("Large.epub")
    let handle = try FileHandle(forWritingTo: large)
    try handle.truncate(atOffset: 50 * 1024 * 1024 + 1)
    try handle.close()
    await model.add(files: [try file("Notes.txt"), folder, large])
    XCTAssertEqual(model.refusal?.components(separatedBy: "\n\n").count, 3)
    XCTAssertEqual(waitingFiles, [])
  }

  func testAFileTheServerRefusesIsLetGoAndOneItCannotTakeNowIsNot() async throws {
    for (status, body, reason, isKept) in [
      (
        403, #"{"error":"pdf_upgrade_required","message":"A Supporter feature."}"#,
        "A Supporter feature.", false
      ),
      (409, #"{"error":"already_saved","rkey":"3k"}"#, "already saved", false),
      (413, "", "couldn’t read it", false),
      (409, #"{"error":"rkey already in use"}"#, nil, false),
      (502, #"{"error":"pdf_unreadable","message":"x"}"#, nil, true),
      (503, "{}", nil, true),
      (429, #"{"error":"Rate limit exceeded"}"#, nil, true),
      (403, #"{"error":"scope_upgrade_required","message":"Log in again."}"#, nil, true),
    ] {
      let model = try await open()
      await model.add(files: [])
      await model.sync()
      server.uploadAnswer = (status, body)
      let before = uploadsAsked
      await model.add(files: [try file("Bark.epub")])
      await model.sync()
      await model.sendingFiles?.value
      XCTAssertEqual(uploadsAsked, before + 1, "\(status)")
      XCTAssertEqual(
        reason.map { model.refusal?.contains($0) == true } ?? (model.refusal == nil), true, body)
      XCTAssertEqual(model.coming, isKept ? ["Bark"] : [], body)
      outbox.clear()
      XCTAssertEqual(waitingFiles, [])
    }
  }

  private var uploadsAsked: Int {
    server.requests.count { ["/api/saved/pdf", "/api/saved/epub"].contains($0.url!.path) }
  }

  func testAFileTheServerHasTroubleWithIsTriedOnceEachTimeTheAppOpensThenLetGo() async throws {
    server.uploadAnswer = (500, "{}")
    var model = try await open()
    await model.add(files: [try file("Bark.pdf")])
    for opened in 1...3 {
      if opened > 1 { model = try await open() }
      for _ in 1...2 {
        await model.sync()
        await model.sendingFiles?.value
      }
      XCTAssertEqual(uploadsAsked, opened)
    }
    XCTAssertTrue(model.refusal!.contains("had trouble"))
    XCTAssertEqual(waitingFiles, [])
  }

  func testAFileHoldsUpNothing() async throws {
    server.set(.sample("a"))
    let model = try await open()
    let model2 = model
    // While the first is on its way.
    server.afterAnswering = (
      "/api/saved/pdf",
      { [server] in
        await model2.perform(.archive(save: "a", true))
        await model2.sync()
        XCTAssertTrue(server.save("a")!.isArchived)
        throw URLError(.networkConnectionLost)
      }
    )
    await model.add(files: [try file("Lost.pdf"), try file("Bark.pdf")])
    XCTAssertTrue(model.save("https://example.com/x"))
    await model.sync()
    await model.sendingFiles?.value
    // The first was tried again once there was news of the second.
    XCTAssertNotNil(model.save(of: "https://example.com/x"))
    XCTAssertTrue(server.uploads.contains { $0.name == "Bark.pdf" })
    XCTAssertNil(model.refusal)
  }
}
