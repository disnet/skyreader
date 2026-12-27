import Foundation
import XCTest

@testable import SkyreaderKit

@MainActor
final class ReadingTests: XCTestCase {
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

  private func open() async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore.open(path: path))
    try await model.load()
    return model
  }

  private func synced() async throws -> LibraryModel {
    let model = try await open()
    await model.sync()
    await model.fetchTexts()
    return model
  }

  // MARK: Texts

  func testWhatIsStillToReadIsReadOffline() async throws {
    var archived = Save.sample("b")
    archived.archivedAt = 1
    var book = Save.sample("c")
    book.contentType = "epub"
    server.set(.sample("a"), archived, book, .sample("d"))
    server.texts = ["a": "<p>A “quoted” text</p>", "b": "<p>B</p>", "c": "<p>C</p>"]
    let model = try await synced()
    XCTAssertEqual(Set(server.textsAsked.map(Set.init)), [["a", "d"], ["c"]], "a book by itself")

    server.isOffline = true
    let again = try await open()
    let a = await again.text(of: again.library.saves["a"]!)
    XCTAssertEqual(a, .html("<p>A “quoted” text</p>"))
    let b = await again.text(of: archived)
    XCTAssertEqual(b, .unreachable)
    let d = await again.text(of: again.library.saves["d"]!)
    XCTAssertEqual(d, SaveText.none, "known to have none")

    // The archive's comes when it's opened, and stays.
    server.isOffline = false
    let fetched = await model.text(of: archived)
    XCTAssertEqual(fetched, .html("<p>B</p>"))
    server.isOffline = true
    let kept = await model.text(of: archived)
    XCTAssertEqual(kept, .html("<p>B</p>"))
  }

  func testATextIsFetchedOnceAndAgainWhenItChanges() async throws {
    server.set(.sample("a"))
    server.texts = ["a": "old"]
    let model = try await synced()
    await model.fetchTexts()
    XCTAssertEqual(server.textsAsked, [["a"]])

    var changed = Save.sample("a")
    changed.updatedAt = "2026-02-02"
    server.set(changed)
    server.texts = ["a": "new"]
    await model.sync()
    await model.fetchTexts()
    let text = await model.text(of: changed)
    XCTAssertEqual(text, .html("new"))

    server.remove("a")
    await model.sync()
    XCTAssertNil(try model.store.text(of: "a"))
  }

  func testTroubleFetchingTextsLeavesTheRestForNextTime() async throws {
    server.set(.sample("a"))
    server.texts = ["a": "text"]
    let model = try await open()
    await model.sync()
    server.next = [(500, "{}")]
    await model.fetchTexts()
    XCTAssertNil(try model.store.text(of: "a"))
    await model.fetchTexts()
    XCTAssertEqual(try model.store.text(of: "a"), "text")
  }

  func testOneTextThatCannotBeHadLeavesTheRest() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c"))
    server.texts = ["a": "A", "b": "B", "c": "C"]
    server.badTexts = ["c"]
    let model = try await synced()
    XCTAssertEqual(try model.store.text(of: "a"), "A")
    XCTAssertEqual(try model.store.text(of: "b"), "B")
  }

  // MARK: Places

  func testAPlaceIsKeptToTheLetterUntilReadOnElsewhere() async throws {
    server.set(.sample("a"))
    let model = try await synced()
    XCTAssertNil(model.place(in: "a"))
    let place = Place(paragraph: 4, offset: 17, total: 40)
    model.keep(place, in: "a")
    XCTAssertEqual(model.place(in: "a"), place, "before anyone is told")
    model.share(place, isAtEnd: false, in: "a")
    await model.sync()
    XCTAssertEqual(server.save("a")?.progress?.paragraphIndex, 4)
    let again = try await open()
    XCTAssertEqual(again.place(in: "a"), place)

    var elsewhere = server.save("a")!
    elsewhere.progress = .init(
      paragraphIndex: 9, totalParagraphs: 40, lastReadAt: Date().milliseconds + 1)
    server.set(elsewhere)
    await again.sync()
    XCTAssertEqual(again.place(in: "a"), Place(paragraph: 9, offset: 0, total: 40))
  }

  func testTheEndIsAllOfItReadAndOpensWhereItWas() async throws {
    server.set(.sample("a"))
    let model = try await synced()
    let place = Place(paragraph: 36, offset: 5, total: 40)
    model.share(place, isAtEnd: true, in: "a")
    XCTAssertEqual(model.library.saves["a"]?.fractionRead, 1)
    XCTAssertEqual(model.place(in: "a"), place)
    let unsent = model.unsentCount
    model.share(place, isAtEnd: true, in: "a")
    XCTAssertEqual(model.unsentCount, unsent, "nothing new to say")
  }

  // MARK: Readings

  func testComingBackAfterTwoWeeksIsANewReading() {
    let day: Milliseconds = 24 * 60 * 60 * 1000
    let now = 100 * day
    var save = Save.sample("a")
    XCTAssertEqual(save.newReadings(openedAt: now), [], "never read")
    save.progress = .init(paragraphIndex: 3, totalParagraphs: 9, lastReadAt: now - 13 * day)
    XCTAssertEqual(save.newReadings(openedAt: now), [])
    save.progress?.lastReadAt = now - 15 * day
    save.highlights = [.object(["id": .string("h"), "createdAt": .number(now - 20 * day)])]
    XCTAssertEqual(save.newReadings(openedAt: now), [now - 20 * day, now])
    save.readings = [now - 20 * day]
    XCTAssertEqual(save.newReadings(openedAt: now), [now])
    save.contentType = "epub"
    XCTAssertEqual(save.newReadings(openedAt: now), [])
  }

  // MARK: Highlights on Margin

  private func publicHighlight() -> Save {
    var save = Save.sample("a")
    save.highlights = [
      .object([
        "id": .string("h"), "marginRkey": .string("3knote"),
        "selector": .object(["exact": .string("A quote")]),
      ])
    ]
    return save
  }

  func testAPublicHighlightLeavesMarginFirst() async throws {
    server.set(publicHighlight())
    let model = try await synced()
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
    XCTAssertEqual(server.save("a")?.highlights, [])
  }

  func testOneMadePublicSinceThePhoneLastHeardDoesToo() async throws {
    var save = Save.sample("a")
    save.highlights = [.object(["id": .string("h")])]
    server.set(save)
    let model = try await synced()
    server.isOffline = true
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    server.isOffline = false
    server.set(publicHighlight())
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
  }

  func testAPublicHighlightsNoteChangesOnMargin() async throws {
    server.set(publicHighlight())
    let model = try await synced()
    func write(_ note: String?) async {
      var highlight = ["id": JSONValue.string("h")]
      highlight["note"] = note.map(JSONValue.string)
      model.perform(.highlight(save: "a", id: "h", .object(highlight), fields: ["note"]))
      await model.sync()
    }
    await write("New")
    XCTAssertEqual(server.marginNotes, ["3knote": "New"])
    await write(nil)
    XCTAssertEqual(server.marginNotes, ["3knote": ""])
    XCTAssertNil(server.save("a")?.highlights[0]["note"])
  }

  func testWithoutPermissionAPublicHighlightStays() async throws {
    server.set(publicHighlight())
    server.marginStatus = 403
    let model = try await synced()
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    await model.sync()
    XCTAssertNotNil(model.refusal)
    XCTAssertEqual(model.library.saves["a"]?.highlights.count, 1)
    XCTAssertEqual(model.unsentCount, 0)
  }

  func testTroubleAtMarginHoldsUpOnlyThatHighlight() async throws {
    server.set(publicHighlight())
    server.marginStatus = 500
    let model = try await synced()
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    model.perform(.archive(save: "a", true))
    await model.sync()
    XCTAssertEqual(server.save("a")?.isArchived, true)
    XCTAssertEqual(server.save("a")?.highlights.count, 1)
    XCTAssertEqual(model.unsentCount, 1)
    XCTAssertEqual(model.library.saves["a"]?.highlights, [], "gone here meanwhile")
    server.marginStatus = 200
    await model.sync()
    XCTAssertEqual(server.save("a")?.highlights, [])
    XCTAssertEqual(model.unsentCount, 0)
  }

  func testOnePutBackWaitsForItsRemoval() async throws {
    server.set(publicHighlight())
    server.marginStatus = 500
    let model = try await synced()
    model.perform(.highlight(save: "a", id: "h", nil, fields: nil))
    // Undone at the very same moment, it would stay removed.
    try await Task.sleep(for: .milliseconds(5))
    let again = JSONValue.object([
      "id": .string("h"), "selector": .object(["exact": .string("A quote")]),
    ])
    model.perform(.highlight(save: "a", id: "h", again, fields: nil))
    await model.sync()
    XCTAssertEqual(model.unsentCount, 2)
    server.marginStatus = 200
    await model.sync()
    XCTAssertEqual(server.marginNotesDeleted, ["3knote"])
    XCTAssertEqual(server.save("a")?.highlights.count, 1)
    XCTAssertNil(server.save("a")?.highlights[0]["marginRkey"])
  }
}
