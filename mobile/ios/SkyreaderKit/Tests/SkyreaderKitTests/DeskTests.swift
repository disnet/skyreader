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
    XCTAssertEqual(desk.settle(pinned: ["z"], isArchived: { $0 != "g" ? false : nil }), [])
    XCTAssertEqual(lie(desk), ["z"])
  }

  func testOnlyWhatMovedGetsANewPlace() {
    func places(_ pieces: (String, Double?)...) -> [Double] {
      Desk.places(for: pieces.map { .init(rkey: $0.0, place: $0.1) })
    }
    XCTAssertEqual(places(), [])
    XCTAssertEqual(places(("a", nil), ("b", nil)), [0, 1])
    XCTAssertEqual(places(("a", 1), ("b", 2), ("c", 3)), [1, 2, 3])
    XCTAssertEqual(places(("n", nil), ("a", 1)), [0, 1], "first")
    XCTAssertEqual(places(("m", nil), ("n", nil), ("a", 1)), [-1, 0, 1])
    XCTAssertEqual(places(("a", 1), ("n", nil)), [1, 2], "last")
    XCTAssertEqual(places(("a", 1), ("m", nil), ("n", nil), ("b", 4)), [1, 2, 3, 4])
    XCTAssertEqual(places(("a", 1), ("c", 3), ("b", 2)), [1, 3, 4], "one of them moved")
    XCTAssertEqual(places(("c", 3), ("a", 1), ("b", 2)), [0, 1, 2], "the other two stay")
    XCTAssertEqual(places(("a", 1), ("b", 1)), [1, 1], "two alike stand by rkey")
    XCTAssertEqual(places(("a", 1), ("n", nil), ("b", 1)), [0, 1, 2], "no room between them")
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

  // MARK: On the reader's other devices

  private let server = FakeServer()

  /// A phone, or as good as: the web app goes by the same rules.
  private func device(_ store: LibraryStore? = nil) async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server, wait: { _ in })
    let model = LibraryModel(client: client, store: try store ?? LibraryStore(path: nil))
    try await model.load()
    return model
  }

  /// With `a` to `e` in the library.
  private func twoDevices() async throws -> (LibraryModel, LibraryModel) {
    server.set(.sample("a"), .sample("b"), .sample("c"), .sample("d"), .sample("e"))
    let (one, other) = (try await device(), try await device())
    await one.sync()
    await other.sync()
    return (one, other)
  }

  func testWhatIsPinnedIsOnAllDevices() async throws {
    let (phone, other) = try await twoDevices()
    for rkey in ["a", "b", "c"] { phone.changeDesk { $0.put(rkey) } }
    phone.changeDesk { $0.lay("d", after: "a") }
    await phone.sync()
    other.changeDesk { $0.lay("e") }
    await other.sync()
    XCTAssertEqual(lie(phone.desk), ["a", "~d", "b", "c"])
    XCTAssertEqual(lie(other.desk), ["~e", "a", "b", "c"], "the loose ones are their own")

    // Moved, offline too: only that one is sent.
    server.isOffline = true
    other.changeDesk { $0.put("c", after: "a") }
    await other.sync()
    server.isOffline = false
    let sent = server.batches.count
    await other.sync()
    XCTAssertEqual(server.batches.dropFirst(sent).flatMap { $0 }.map(\.change).count, 1)
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["a", "~d", "c", "b"])

    // Unpinned here, and pinned there while it lies loose here.
    phone.changeDesk { $0.loosen("b") }
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(phone.desk), ["a", "c", "~b"])
    XCTAssertEqual(lie(other.desk), ["~e", "a", "c"])
    other.changeDesk { $0.put("b", at: 0) }
    await other.sync()
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["b", "a", "c"])
    XCTAssertEqual(lie(other.desk), ["b", "~e", "a", "c"])

    // Done takes it off everywhere, and undoing that puts it back.
    phone.perform(.archive(save: "a", true))
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(other.desk), ["b", "~e", "c"])
    phone.perform(.archive(save: "a", false))
    phone.changeDesk { $0.putBack("a", at: 1, loose: false) }
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(phone.desk), ["b", "a", "c"])
    XCTAssertEqual(other.desk.pieces.filter { $0 != "e" }, ["b", "a", "c"])
    XCTAssertEqual(phone.unsentCount, 0)
  }

  func testOnePinnedFromTheArchiveStaysElsewhereToo() async throws {
    let (phone, other) = try await twoDevices()
    phone.perform(.archive(save: "a", true))
    phone.changeDesk { $0.put("a") }
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(other.desk), ["a"])
    other.changeDesk { $0.loosen("a") }
    await other.sync()
    await phone.sync()
    XCTAssertEqual(lie(other.desk), ["~a"])
    XCTAssertEqual(lie(phone.desk), [])
  }

  func testTheOpenOneStaysWhenItIsTakenOffElsewhere() async throws {
    let (phone, other) = try await twoDevices()
    phone.changeDesk {
      $0.put("a")
      $0.put("b")
      $0.lay("c")
    }
    phone.openPiece = "a"
    await phone.sync()
    await other.sync()
    other.changeDesk { $0.take("a") }
    other.changeDesk { $0.take("b") }
    await other.sync()
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["~a"])
    phone.changeDesk { $0.goOn(from: "a") }
    XCTAssertEqual(lie(phone.desk), ["~a"], "going on doesn't pin it again")
    phone.changeDesk { $0.lay("d") }
    XCTAssertEqual(lie(phone.desk), ["~d"])
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(other.desk), [])
  }

  func testTwoDesksArePutTogetherTheFirstTime() async throws {
    let (_, other) = try await twoDevices()
    for rkey in ["a", "b", "c"] { other.changeDesk { $0.put(rkey) } }
    other.changeDesk { $0.take("c") }
    await other.sync()

    // From before they were kept together.
    let store = try LibraryStore(path: nil)
    let old = #"{"pieces": ["d", "c", "e", "b"], "loose": "d", "staying": [], "awaited": []}"#
    try store.keep(try JSONDecoder().decode(Desk.self, from: Data(old.utf8)))
    let phone = try await device(store)
    XCTAssertEqual(lie(phone.desk), ["~d", "c", "e", "b"])
    await phone.sync()
    // What it has of its own is sent then.
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["~d", "a", "b", "e"], "the other took one off since")
    await other.sync()
    XCTAssertEqual(lie(other.desk), ["a", "b", "e"])
    let again = try await device(store)
    XCTAssertEqual(lie(again.desk), ["~d", "a", "b", "e"])
    XCTAssertEqual(again.unsentCount, 0)
  }

  func testWhatIsDoneBeforeDesksArePutTogetherIsKept() async throws {
    let (_, other) = try await twoDevices()
    for rkey in ["a", "b"] { other.changeDesk { $0.put(rkey) } }
    other.changeDesk { $0.take("b") }
    await other.sync()
    let store = try LibraryStore(path: nil)
    let old = #"{"pieces": ["a", "d"], "staying": [], "awaited": []}"#
    try store.keep(try JSONDecoder().decode(Desk.self, from: Data(old.utf8)))
    let phone = try await device(store)
    server.pageSize = 1
    let syncing = Task { await phone.sync() }
    while phone.library.saves["a"] == nil || phone.library.saves["b"] == nil {
      await Task.yield()
    }
    XCTAssertNil(phone.desk.isJoined)
    phone.changeDesk { $0.take("a") }
    phone.changeDesk { $0.put("b") }
    await syncing.value
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["b", "d"])
  }

  func testOnePinnedFromTheArchiveIsPutTogetherToo() async throws {
    var archived = Save.sample("a")
    archived.archivedAt = 5000
    server.set(archived)
    let store = try LibraryStore(path: nil)
    let old = #"{"pieces": ["a"], "staying": ["a"], "awaited": []}"#
    try store.keep(try JSONDecoder().decode(Desk.self, from: Data(old.utf8)))
    let phone = try await device(store)
    await phone.sync()
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["a"])
    // The server dates archiving by when it heard, a little later.
    XCTAssertEqual(server.batches.flatMap { $0 }.map(\.at), [65000])
  }

  func testAMoveElsewhereIsTakenInWhenTheRestOfASyncIsLost() async throws {
    let (phone, other) = try await twoDevices()
    for rkey in ["a", "b", "c"] { phone.changeDesk { $0.put(rkey) } }
    await phone.sync()
    await other.sync()
    other.changeDesk { $0.put("a", after: "c") }
    await other.sync()
    for rkey in ["x", "y", "z"] { server.set(.sample(rkey)) }
    server.afterAnswering = ("/api/library/sync", { [server] in server.isOffline = true })
    await phone.sync()
    XCTAssertNil(phone.library.saves["z"])
    phone.changeDesk { $0.put("d") }
    server.isOffline = false
    await phone.sync()
    await other.sync()
    XCTAssertEqual(lie(phone.desk), ["b", "c", "a", "d"])
    XCTAssertEqual(lie(other.desk), ["b", "c", "a", "d"])
  }

  func testADeletedOneComesBackToItsPlace() async throws {
    let (phone, other) = try await twoDevices()
    for rkey in ["a", "b", "c"] { phone.changeDesk { $0.put(rkey) } }
    await phone.sync()
    await other.sync()
    let deletion = try XCTUnwrap(phone.delete(["c"]))
    for rkey in ["d", "e"] { other.changeDesk { $0.put(rkey, at: 0) } }
    await other.sync()
    await phone.sync()
    XCTAssertEqual(lie(phone.desk), ["e", "d", "a", "b"])
    phone.undo(deletion)
    XCTAssertEqual(lie(phone.desk), ["e", "d", "a", "b", "c"])
  }

  func testNothingIsSaidOfAPinOnWhatIsGone() async throws {
    let (phone, _) = try await twoDevices()
    server.isOffline = true
    phone.changeDesk { $0.put("a") }
    server.remove("a")
    server.isOffline = false
    await phone.sync()
    XCTAssertNil(phone.refusal)
    XCTAssertEqual(lie(phone.desk), [])
    XCTAssertEqual(phone.unsentCount, 0)
  }
}
