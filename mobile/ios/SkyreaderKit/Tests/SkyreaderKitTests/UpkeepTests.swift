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
    XCTAssertTrue(model.changeDesk { $0.put("a") && $0.put("c") })
    XCTAssertEqual(model.perform(.archive(save: "", true), toAll: ["a", "b"]), 0)
    XCTAssertEqual(model.library.inbox.map(\.rkey), ["c"])
    XCTAssertEqual(model.desk.pieces, ["c"])
    await model.sync()
    XCTAssertEqual(server.batches.map(\.count), [2])
    XCTAssertTrue(server.save("b")!.isArchived)
    model.perform(.archive(save: "", false), toAll: ["a", "b"])
    model.perform(.delete(save: ""), toAll: ["b", "c"])
    XCTAssertEqual(model.library.inbox.map(\.rkey), ["a"])
    await model.sync()
    XCTAssertNil(server.save("c"))
    XCTAssertEqual(model.unsentCount, 0)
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
      ("example.com", "https://example.com"), ("www.a.co/x y", nil),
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
    for (status, body, reason) in [
      (
        403, #"{"error":"pdf_upgrade_required","message":"A Supporter feature."}"#,
        "A Supporter feature."
      ),
      (409, #"{"error":"already_saved","message":"x","rkey":"3k"}"#, "already in your Library"),
      (500, "{}", "try adding it again"),
      (409, #"{"error":"rkey already in use"}"#, nil),
      (429, #"{"error":"Rate limit exceeded"}"#, nil),
      (403, #"{"error":"scope_upgrade_required","message":"Please log in again."}"#, nil),
    ] {
      server.isOffline = true
      let model = try await open()
      await model.add(files: [try file("Bark.epub")])
      await model.sync()
      server.isOffline = false
      server.afterAnswering = (
        "/api/library/sync", { [server] in server.next = [(status, body)] }
      )
      await model.sync()
      if let reason {
        XCTAssertTrue(model.refusal?.contains(reason) == true, "\(status) \(body)")
      } else {
        XCTAssertNil(model.refusal, "\(status) \(body)")
      }
      let isKept = status == 429 || body.contains("scope")
      XCTAssertEqual(model.coming, isKept ? ["Bark"] : [], "\(status) \(body)")
      outbox.clear()
      XCTAssertEqual(waitingFiles, [])
    }
  }

  func testAFileHoldsUpNoLink() async throws {
    server.isOffline = true
    let model = try await open()
    await model.add(files: [try file("Bark.pdf")])
    XCTAssertTrue(model.save("https://example.com/x"))
    await model.sync()
    server.isOffline = false
    await model.sync()
    let sent = server.requests.map { $0.url!.path }.filter { $0.hasPrefix("/api/saved") }
    XCTAssertEqual(sent, ["/api/saved", "/api/saved/pdf"])
  }
}
