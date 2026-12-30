import Foundation
import XCTest

@testable import SkyreaderKit

@MainActor
final class LibraryModelTests: XCTestCase {
  private var server: FakeServer!
  private var path: String!

  override func setUp() async throws {
    server = FakeServer()
    path =
      FileManager.default.temporaryDirectory
      .appendingPathComponent("\(UUID().uuidString).sqlite").path
  }

  override func tearDown() async throws {
    for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
  }

  /// The app, as opened: a second one is the app closed and opened again.
  private func open() async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore.open(path: path))
    try await model.load()
    return model
  }

  func testTheWholeLibraryThenWhatChanged() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c"))
    let model = try await open()
    XCTAssertFalse(model.hasSynced)
    await model.sync()
    XCTAssertTrue(model.hasSynced)
    XCTAssertEqual(Set(model.library.saves.keys), ["a", "b", "c"])

    server.set(.sample("b", title: "Changed"), .sample("d"))
    server.remove("a")
    await model.sync()
    XCTAssertEqual(Set(model.library.saves.keys), ["b", "c", "d"])
    XCTAssertEqual(model.library.saves["b"]?.title, "Changed")

    server.isOffline = true
    let again = try await open()
    XCTAssertTrue(again.hasSynced)
    XCTAssertEqual(again.library.saves, model.library.saves)
  }

  func testDoneOfflineItIsKeptAndSentLater() async throws {
    server.set(.sample("a"), .sample("b"))
    let model = try await open()
    await model.sync()
    server.isOffline = true
    model.perform(.archive(save: "a", true))
    model.perform(.tag(save: "a", "trees", on: true))
    await model.sync()
    XCTAssertEqual(model.library.shelf.only(.done).map(\.rkey), ["a"])
    XCTAssertEqual(model.unsentCount, 2)
    XCTAssertNil(model.problem, "having no connection isn't one")

    let again = try await open()
    XCTAssertEqual(again.library.shelf.only(.done).map(\.rkey), ["a"])
    server.isOffline = false
    await again.sync()
    XCTAssertEqual(server.save("a")?.tags, ["trees"])
    XCTAssertEqual(again.unsentCount, 0)
    XCTAssertEqual(again.library.saves["a"], server.save("a"))
  }

  func testAnAnswerThatNeverCameIsAskedForAgain() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    // The server did it, and the phone never heard.
    server.afterAnswering = (
      "/api/library/actions", { @Sendable in throw URLError(.networkConnectionLost) }
    )
    model.perform(.tag(save: "a", "trees", on: true))
    model.perform(.tag(save: "a", "trees", on: false))
    model.perform(.tag(save: "a", "bark", on: true))
    await model.sync()
    XCTAssertEqual(model.library.saves["a"]?.tags, ["bark"])
    await model.sync()
    XCTAssertEqual(server.batches.count, 2)
    XCTAssertEqual(server.save("a")?.tags, ["bark"])
    XCTAssertEqual(try LibraryStore(path: path).load().queue.count, 0)
  }

  func testWhatItDidStaysOnScreenUntilTheServerSaysOtherwise() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    // Another device unarchived it later, so the server takes no notice of this.
    server.afterAnswering = (
      "/api/library/actions",
      { @Sendable [server] in
        server!.set(.sample("a", title: "Theirs"))
        let shown = await model.library.saves["a"]?.isArchived
        XCTAssertEqual(shown, true)
      }
    )
    model.perform(.archive(save: "a", true))
    await model.sync()
    XCTAssertEqual(model.library.saves["a"]?.title, "Theirs")
    XCTAssertEqual(model.library.saves["a"]?.isArchived, false)
  }

  func testOneTurnedDownIsUndoneAndSaid() async throws {
    server.set(.sample("a"), .sample("b"))
    let model = try await open()
    await model.sync()
    server.remove("a")
    server.isOffline = true
    model.perform(.archive(save: "a", true))
    model.perform(.archive(save: "b", true))
    await model.sync()
    server.isOffline = false
    await model.sync()
    XCTAssertEqual(model.refusal, "No such save")
    XCTAssertNil(model.library.saves["a"])
    XCTAssertEqual(model.library.shelf.only(.done).map(\.rkey), ["b"])
    XCTAssertEqual(try LibraryStore(path: path).load().queue.count, 0)
  }

  func testWhatCannotBeDoneIsNotSent() async throws {
    let model = try await open()
    await model.sync()
    model.perform(.archive(save: "nowhere", true))
    await model.sync()
    XCTAssertEqual(server.batches.count, 0)
  }

  func testFiftyAtATimeInOrder() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    server.isOffline = true
    for n in 0..<60 { model.perform(.edit(save: "a", ["title": .string("Title \(n)")])) }
    await model.sync()
    server.isOffline = false
    await model.sync()
    XCTAssertEqual(server.batches.map(\.count), [50, 10])
    XCTAssertEqual(server.save("a")?.title, "Title 59")
    XCTAssertEqual(model.library.saves["a"]?.title, "Title 59")
  }

  func testDoneWhileSyncingIsSentToo() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    server.set(.sample("a", title: "Changed"))
    server.afterAnswering = (
      "/api/library/sync",
      { @Sendable in await model.perform(.tag(save: "a", "late", on: true)) }
    )
    await model.sync()
    XCTAssertEqual(model.library.saves["a"]?.tags, ["late"])
    await model.sync()
    XCTAssertEqual(server.save("a")?.tags, ["late"])
    XCTAssertEqual(model.library.saves["a"]?.tags, ["late"])
  }

  func testTroubleSendingDoesNotHoldUpWhatIsNew() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    server.isOffline = true
    model.perform(.archive(save: "a", true))
    await model.sync()
    server.isOffline = false
    server.set(.sample("b"))
    server.next = [(500, "{}")]
    await model.sync()
    XCTAssertNotNil(model.problem)
    XCTAssertNotNil(model.library.saves["b"])
    XCTAssertEqual(model.unsentCount, 1)
    XCTAssertEqual(model.library.shelf.only(.done).map(\.rkey), ["a"])
    await model.sync()
    XCTAssertNil(model.problem)
    XCTAssertEqual(server.save("a")?.isArchived, true)
  }

  func testHalfALibraryIsNotTheWhole() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c"))
    let model = try await open()
    server.afterAnswering = (
      "/api/library/sync", { @Sendable [server] in server!.isOffline = true }
    )
    await model.sync()
    XCTAssertEqual(model.library.saves.count, 2)
    let again = try await open()
    XCTAssertFalse(again.hasSynced)
    server.isOffline = false
    await again.sync()
    XCTAssertTrue(again.hasSynced)
    XCTAssertEqual(again.library.saves.count, 3)
  }

  func testUnarchivesWithAClockThatIsBehind() async throws {
    var archived = Save.sample("a")
    archived.archivedAt = Date().milliseconds + 300_000
    server.set(archived)
    let model = try await open()
    await model.sync()
    model.perform(.archive(save: "a", false))
    XCTAssertEqual(model.library.saves["a"]?.isArchived, false)
    await model.sync()
    XCTAssertEqual(server.save("a")?.isArchived, false)
  }

  func testADamagedCopyIsFetchedAgain() async throws {
    server.set(.sample("a"))
    try Data("not a database, but long enough to be looked at as if it were one".utf8)
      .write(to: URL(fileURLWithPath: path))
    XCTAssertThrowsError(try LibraryStore(path: path))
    let model = try await open()
    await model.sync()
    XCTAssertEqual(model.library.saves.count, 1)

    server.isOffline = true
    model.perform(.archive(save: "a", true))
    await model.sync()
    try LibraryStore(path: path).damage()
    server.isOffline = false
    let again = try await open()
    XCTAssertFalse(again.hasSynced)
    XCTAssertEqual(again.unsentCount, 1, "what the reader did is still there")
    await again.sync()
    XCTAssertEqual(again.library.shelf.only(.done).map(\.rkey), ["a"])
  }

  func testASessionThatIsOverSaysSoAndLosesNothing() async throws {
    server.set(.sample("a"))
    let model = try await open()
    await model.sync()
    var signedOut = false
    model.onSignedOut = { signedOut = true }
    server.isOffline = true
    model.perform(.archive(save: "a", true))
    await model.sync()
    server.isOffline = false
    server.next = [(401, "{}")]
    await model.sync()
    XCTAssertTrue(signedOut)
    let again = try await open()
    await again.sync()
    XCTAssertEqual(server.save("a")?.isArchived, true)
  }
}
