import XCTest

@testable import SkyreaderKit

final class HomeTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_790_000_000)
  private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
  }

  private func library(_ saves: Save...) -> Library {
    var library = Library()
    for save in saves { library.saves[save.rkey] = save }
    return library
  }

  private func daysAgo(_ days: Double) -> Double { now.milliseconds - days * 24 * 60 * 60 * 1000 }

  private func highlight(_ id: String, _ fields: [String: JSONValue] = [:]) -> JSONValue {
    .object(
      ["id": .string(id), "selector": .object(["type": .string("T"), "exact": .string(id)]),
        "createdAt": .number(daysAgo(30))].merging(fields) { $1 })
  }

  func testWhatIsDueComesTheLongestWaitingFirst() {
    var (a, b, c) = (Save.sample("a"), Save.sample("b"), Save.sample("c"))
    a.resurfaceAt = daysAgo(1)
    b.resurfaceAt = daysAgo(3)
    b.archivedAt = 1
    c.resurfaceAt = daysAgo(-1)
    XCTAssertEqual(library(a, b, c, .sample("d")).dueBack(now: now).map(\.rkey), ["b", "a"])
  }

  func testHalfReadAndRecentlySaved() {
    func save(_ rkey: String, _ day: Int, read: Int? = nil, at: Double = 0) -> Save {
      var save = Save.sample(rkey, savedAt: "2026-01-0\(day)")
      save.progress = read.map { .init(paragraphIndex: $0, totalParagraphs: 100, lastReadAt: at) }
      return save
    }
    var archived = save("z", 9, read: 5, at: 9)
    archived.archivedAt = 1
    let library = library(
      save("a", 1, read: 5, at: 1), save("b", 2, read: 50, at: 2), save("c", 3, read: 99, at: 3),
      save("d", 4), save("e", 5), archived)
    XCTAssertEqual(library.halfRead(3).map(\.rkey), ["b", "a"])
    XCTAssertEqual(library.halfRead(1).map(\.rkey), ["b"])
    XCTAssertEqual(library.recentlySaved(2, besides: ["e"]).map(\.rkey), ["d", "c"])
    XCTAssertEqual(Set(library.fromFurtherDown(2, besides: ["c"]).map(\.rkey)), ["d", "e"])
    XCTAssertEqual(library.fromFurtherDown(9, besides: []).count, 5)
  }

  func testThePinnedCollectionsAndTheNewestInEach() {
    var library = library(
      .sample("a", savedAt: "2026-01-01"), .sample("b", savedAt: "2026-01-03"),
      .sample("c", savedAt: "2026-01-02"))
    for (position, id) in ["x", "y"].enumerated() {
      library.collections[id] = ShelfCollection(
        id: id, name: id, position: Double(position), pinned: id == "y", saves: ["a", "b", "c"])
    }
    XCTAssertEqual(library.pinnedCollections.map(\.id), ["y"])
    XCTAssertEqual(
      library.newest(in: library.pinnedCollections[0], 2).map(\.rkey), ["b", "c"])
  }

  private func turns(_ highlights: JSONValue...) -> [String] {
    var save = Save.sample("a")
    save.highlights = highlights
    var library = library(save)
    var turns: [String] = []
    while let next = library.highlightToRevisit(now: now, calendar: utc) {
      turns.append(next.id)
      library.saves["a"]?.highlights.removeAll { $0["id"]?.string == next.id }
    }
    return turns
  }

  func testTheHighlightSeenLongestAgoIsNext() {
    XCTAssertEqual(
      turns(
        highlight("today", ["lastReviewedAt": .number(daysAgo(0))]),
        highlight("new", ["createdAt": .number(daysAgo(0.5))]),
        highlight("lately", ["lastReviewedAt": .number(daysAgo(10))]),
        highlight("soon", ["lastReviewedAt": .number(daysAgo(5)), "reviewIntent": .string("soon")]),
        highlight(
          "someday", ["lastReviewedAt": .number(daysAgo(90)), "reviewIntent": .string("someday")]),
        highlight("never", ["reviewIntent": .string("never")]),
        highlight("wordless", ["selector": .object(["type": .string("T"), "exact": .string(" ")])]),
        highlight("odd", ["selector": .object(["exact": .string("Words")])]),
        highlight("unseen", ["reviewIntent": .string("someday")])),
      ["unseen", "soon", "lately", "someday", "new", "today"])
  }

  func testAnotherHighlightIsNotTheSameOne() {
    var save = Save.sample("a")
    save.highlights = [highlight("x")]
    let x = HighlightID(save: "a", id: "x")
    XCTAssertEqual(library(save).highlightToRevisit(after: x, now: now), x)
    save.highlights.append(highlight("y", ["lastReviewedAt": .number(daysAgo(0))]))
    XCTAssertEqual(library(save).highlightToRevisit(after: x, now: now)?.id, "y")
    XCTAssertNil(library(.sample("b")).highlightToRevisit(now: now))
  }

  func testTheDaysOrderIsTheWebApps() {
    // From `dailyScore` in frontend/src/lib/utils/dailyMagazine.ts.
    XCTAssertEqual(Library.score("2026-12-26", "3kabc"), 1682502534)
    XCTAssertEqual(Library.score("2026-12-26", "é"), 610267631)
  }

  func testArrangingHome() throws {
    var layout = HomeLayout()
    XCTAssertEqual(layout.order, HomeSection.allCases)
    XCTAssertEqual(layout.shown, [.backAgain, .highlight, .recentlySaved, .pinned])
    layout.arrange([.pinned, .furtherDown, .backAgain, .highlight, .recentlySaved])
    layout.show(.furtherDown, true)
    layout.show(.highlight, false)
    XCTAssertEqual(layout.shown, [.pinned, .furtherDown, .backAgain, .recentlySaved])
    let kept = try JSONDecoder().decode(HomeLayout.self, from: JSONEncoder().encode(layout))
    XCTAssertEqual(kept, layout)
    // One that wasn't there when it was arranged, and one that no longer is.
    let old = Data(#"{"arranged": ["pinned", "gone", "backAgain"], "chosen": {"gone": true}}"#.utf8)
    XCTAssertEqual(
      try JSONDecoder().decode(HomeLayout.self, from: old).order,
      [.pinned, .furtherDown, .backAgain, .highlight, .recentlySaved])
  }

  @MainActor
  func testWhatHomeDoesReachesTheServer() async throws {
    let server = FakeServer()
    var save = Save.sample("a")
    save.resurfaceAt = 1
    save.highlights = [highlight("x", ["color": .string("yellow")])]
    server.set(save)
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server, wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore(path: nil))
    try await model.load()
    await model.sync()
    let x = HighlightID(save: "a", id: "x")
    model.cameBack("a")
    model.setNote("A thought", on: x)
    model.revisited(x, now: now)
    await model.sync()
    let after = try XCTUnwrap(server.save("a"))
    XCTAssertNil(after.resurfaceAt)
    let kept = try XCTUnwrap(after.highlight("x"))
    XCTAssertEqual(kept["note"], .string("A thought"))
    XCTAssertEqual(kept["lastReviewedAt"], .number(now.milliseconds))
    XCTAssertEqual(kept["color"], .string("yellow"))
    model.setNote("", on: x)
    XCTAssertNil(model.library.saves["a"]?.highlight("x")?["note"])
    let sent = server.batches.flatMap { $0 }.count
    model.cameBack("a")
    await model.sync()
    XCTAssertEqual(server.batches.flatMap { $0 }.count, sent + 1, "only the note")
  }
}
