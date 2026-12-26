import XCTest

@testable import SkyreaderKit

@MainActor
final class DeskTests: XCTestCase {
  func testPiecesGoNextToTheOneTheyCameFrom() {
    var desk = Desk()
    XCTAssertEqual(desk.around("a"), ["a"])
    for rkey in ["a", "b", "c"] { XCTAssertTrue(desk.put(rkey)) }
    XCTAssertTrue(desk.put("d", after: "a"))
    XCTAssertEqual(desk.pieces, ["a", "d", "b", "c"])
    XCTAssertTrue(desk.put("a", after: "c"), "moved, when it's there already")
    XCTAssertEqual(desk.pieces, ["d", "b", "c", "a"])
    XCTAssertTrue(desk.put("b", after: "b"))
    XCTAssertEqual(desk.pieces, ["d", "b", "c", "a"])
    XCTAssertEqual(desk.around("b"), desk.pieces)
    XCTAssertEqual(desk.around("z"), ["z", "d", "b", "c", "a"])
  }

  func testItHoldsSix() {
    var desk = Desk()
    for rkey in ["a", "b", "c", "d", "e"] { XCTAssertTrue(desk.put(rkey)) }
    XCTAssertTrue(desk.await("https://a.test"))
    XCTAssertTrue(desk.isFull, "with the one that's coming")
    XCTAssertFalse(desk.put("g"))
    XCTAssertFalse(desk.put("g", at: 0))
    XCTAssertFalse(desk.await("https://b.test"))
    XCTAssertTrue(desk.put("a", after: "b"))
    desk.take("c")
    XCTAssertTrue(desk.put("g", at: 2))
    XCTAssertEqual(desk.pieces, ["b", "a", "g", "d", "e"])
    // Refused, or taken out of the Library elsewhere.
    desk.settle(has: { $0 != "g" }, saved: { _ in nil }, isComing: { _ in false })
    XCTAssertEqual(desk.pieces, ["b", "a", "d", "e"])
    XCTAssertEqual(desk.awaited, [])
  }

  func testItIsKeptAndLosesWhatIsFinishedWith() async throws {
    let server = FakeServer()
    server.set(.sample("a"), .sample("b"), .sample("c"))
    let path = FileManager.default.temporaryDirectory
      .appendingPathComponent("\(UUID().uuidString).sqlite").path
    defer {
      for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
    }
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
    for rkey in ["a", "b", "c"] { model.changeDesk { $0.put(rkey) } }
    model.perform(.archive(save: "b", true))
    XCTAssertEqual(model.desk.pieces, ["a", "c"])

    let again = try await open()
    XCTAssertEqual(again.desk.pieces, ["a", "c"])
    server.remove("a")
    await again.sync()
    XCTAssertEqual(again.desk.pieces, ["c"])
  }
}
