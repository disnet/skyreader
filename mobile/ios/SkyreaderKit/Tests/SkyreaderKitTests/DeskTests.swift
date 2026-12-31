import XCTest

@testable import SkyreaderKit

@MainActor
final class DeskTests: XCTestCase {
  private func lie(_ desk: Desk) -> [String] {
    desk.pieces.map { $0 == desk.loose ? "~" + $0 : $0 }
  }

  func testPiecesGoNextToTheOneTheyCameFrom() {
    var desk = Desk()
    XCTAssertEqual(desk.around("a"), ["a"])
    for rkey in ["a", "b", "c"] { desk.put(rkey) }
    desk.put("d", after: "a")
    XCTAssertEqual(desk.pieces, ["a", "d", "b", "c"])
    desk.put("a", after: "c")
    XCTAssertEqual(desk.pieces, ["d", "b", "c", "a"], "moved, when it's there already")
    desk.put("b", after: "b")
    XCTAssertEqual(desk.pieces, ["d", "b", "c", "a"])
    XCTAssertEqual(desk.around("b"), desk.pieces)
    XCTAssertEqual(desk.around("z"), ["z", "d", "b", "c", "a"])
    desk.take("c")
    desk.put("c", at: 1)
    XCTAssertEqual(desk.pieces, ["d", "c", "b", "a"])
    desk.put("c", at: 9)
    XCTAssertEqual(desk.pieces, ["d", "c", "b", "a"], "only moved by putting it next to another")
  }

  func testWhatIsOpenedLiesLooseUntilTheNext() {
    var desk = Desk()
    desk.put("k")
    desk.lay("a")
    XCTAssertEqual(lie(desk), ["~a", "k"])
    desk.lay("b")
    XCTAssertEqual(lie(desk), ["~b", "k"])
    desk.lay("k")
    desk.lay("b")
    XCTAssertEqual(lie(desk), ["~b", "k"], "opened again, each is as it was")
    // A link's page goes next to its source, which is kept.
    desk.lay("l", after: "b")
    XCTAssertEqual(lie(desk), ["b", "~l", "k"])
    desk.lay("m", after: "k")
    XCTAssertEqual(lie(desk), ["b", "k", "~m"])
    desk.keep("m")
    desk.lay("n")
    XCTAssertEqual(lie(desk), ["~n", "b", "k", "m"])
    desk.put("n", after: "b")
    XCTAssertEqual(lie(desk), ["b", "n", "k", "m"], "moved, it's kept")
  }

  func testOnlyOneIsLoose() {
    var desk = Desk()
    desk.put("k")
    desk.lay("a")
    desk.loosen("k")
    XCTAssertEqual(lie(desk), ["~k"])
    desk.loosen("z")
    XCTAssertEqual(lie(desk), ["~k"])
    desk.keep("z")
    XCTAssertEqual(lie(desk), ["z", "~k"])
    desk.take("k")
    XCTAssertNil(desk.loose)
    desk.putBack("k", at: 1, loose: true)
    XCTAssertEqual(lie(desk), ["z", "~k"], "as it was")
    desk.lay("n")
    desk.putBack("k", at: 1, loose: true)
    XCTAssertEqual(lie(desk), ["~n", "k", "z"], "another is loose by now")
    // Taken out of the Library elsewhere.
    desk.take("k")
    desk.lay("g")
    desk.settle(
      isArchived: { $0 != "g" ? false : nil }, saved: { _ in nil }, isComing: { _ in false })
    XCTAssertEqual(lie(desk), ["z"])
  }

  func testGoingOnKeepsOneUnlessItWasUnpinned() {
    var desk = Desk()
    desk.put("k")
    desk.lay("a")
    desk.goOn(from: "a")
    XCTAssertEqual(lie(desk), ["a", "k"])
    desk.loosen("a")
    desk.goOn(from: "a")
    XCTAssertEqual(lie(desk), ["~a", "k"])
    XCTAssertFalse(desk.isOnlyLookedInto("a"))
    // A link's new page would take its place, so that keeps it.
    var other = desk
    other.lay("l", after: "a")
    XCTAssertEqual(lie(other), ["a", "~l", "k"])
    // Taken off and opened again, it's as any other.
    desk.take("a")
    desk.lay("a")
    XCTAssertTrue(desk.isOnlyLookedInto("a"))
    desk.goOn(from: "a")
    XCTAssertEqual(lie(desk), ["a", "k"])
  }

  func testOneFromBeforeThereWasALooseOneIsAllKept() async throws {
    let old = #"{"pieces": ["a", "b"], "staying": ["b"], "awaited": []}"#
    let desk = try JSONDecoder().decode(Desk.self, from: Data(old.utf8))
    XCTAssertEqual(lie(desk), ["a", "b"])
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
    model.changeDesk { $0.loosen("c") }
    model.perform(.archive(save: "b", true))
    XCTAssertEqual(model.desk.pieces, ["a", "c"])

    let again = try await open()
    XCTAssertEqual(again.desk.pieces, ["a", "c"])
    XCTAssertEqual(again.desk.loose, "c")
    // Re-reading one from the Archive.
    again.changeDesk { $0.put("b") }
    var elsewhere = try XCTUnwrap(server.save("c"))
    elsewhere.archivedAt = 1
    server.set(elsewhere)
    server.remove("a")
    await again.sync()
    XCTAssertEqual(again.desk.pieces, ["b"])
  }
}
