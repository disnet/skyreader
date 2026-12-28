import XCTest

@testable import SkyreaderKit

final class HighlightsTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_790_000_000)
  private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
  }

  private func daysAgo(_ days: Double) -> Double { now.milliseconds - days * 24 * 60 * 60 * 1000 }

  private func highlight(
    _ id: String, _ days: Double = 30, _ fields: [String: JSONValue] = [:]
  ) -> JSONValue {
    .object(
      [
        "id": .string(id), "selector": .object(["type": .string("T"), "exact": .string(id)]),
        "createdAt": .number(daysAgo(days)),
      ].merging(fields) { $1 })
  }

  private func library(_ saves: (title: String, highlights: [JSONValue])...) -> Library {
    var library = Library()
    for (title, highlights) in saves {
      var save = Save.sample(title.lowercased(), title: title)
      save.highlights = highlights
      library.saves[save.rkey] = save
    }
    return library
  }

  private func ids(_ found: [HighlightedSave]) -> [[String]] {
    found.map { $0.highlights.map(\.id.id) }
  }

  func testTheyAreGatheredBySave() {
    let library = library(
      ("Bark", [highlight("b2", 5), highlight("b1", 50)]), ("Ants", [highlight("a", 10)]),
      ("Clay", [highlight("c", 1)]), ("None", []),
      (
        "Odd",
        [
          highlight(
            "wordless", 1, ["selector": .object(["type": .string("T"), "exact": .string(" ")])])
        ]
      ))
    XCTAssertEqual(ids(library.highlighted()), [["c"], ["b1", "b2"], ["a"]])
    XCTAssertEqual(ids(library.highlighted(sort: .oldest)), [["b1", "b2"], ["a"], ["c"]])
    XCTAssertEqual(ids(library.highlighted(sort: .title)), [["a"], ["b1", "b2"], ["c"]])
  }

  func testTheyAreFoundByWordsNotesTagsAndTitles() {
    let library = library(
      (
        "Bark",
        [
          highlight(
            "x", 3, ["passage": .string("It grows\nover a WOUND"), "note": .string("Slowly")]),
          highlight("y", 2, ["tags": .array([.string("Café")])]),
        ]
      ), ("Ants", [highlight("z")]))
    func found(_ text: String) -> [[String]] { ids(library.highlighted(matching: text)) }
    XCTAssertEqual(found("wound slow"), [["x"]])
    XCTAssertEqual(found("cafe"), [["y"]])
    XCTAssertEqual(found("bark"), [["x", "y"]])
    XCTAssertEqual(found("bark wound"), [["x"]], "some in the title, and the rest in it")
    XCTAssertEqual(found("ants wound"), [])
    XCTAssertEqual(found(" ").count, 2)
  }

  func testOnlySome() {
    let trees = JSONValue.array([.string("Trees")])
    let library = library(
      (
        "Bark",
        [
          highlight("noted", 3, ["note": .string("Yes")]),
          highlight("blank", 3, ["note": .string("")]),
          highlight("open", 2, ["marginRkey": .string("3k")]),
          highlight("tagged", 1, ["tags": trees]),
        ]
      ),
      ("Ants", [highlight("other", 1, ["tags": .array([.string("trees"), .string("Ants")])])]))
    XCTAssertEqual(ids(library.highlighted(only: .noted)), [["noted"]])
    XCTAssertEqual(ids(library.highlighted(only: .published)), [["open"]])
    XCTAssertEqual(
      Set(ids(library.highlighted(only: .tag("TREES"))).joined()), ["tagged", "other"])
    XCTAssertEqual(ids(library.highlighted(matching: "bark", only: .tag("trees"))), [["tagged"]])
    XCTAssertTrue(HighlightFilter.tag("Trees").isSame(as: .tag("trees")))
    XCTAssertFalse(HighlightFilter.tag("noted").isSame(as: .noted))
    XCTAssertEqual(library.highlighted().tags.map(\.count), [2, 1])
    XCTAssertEqual(library.highlighted().tags.last?.name, "Ants")
  }

  func testTheLastPinnedComesFirst() {
    let library = library(
      ("Bark", [highlight("a", 3, ["pinnedAt": .number(1)]), highlight("b")]),
      ("Ants", [highlight("c", 9, ["pinnedAt": .number(2)])]))
    XCTAssertEqual(library.highlighted().pinned.map(\.id.id), ["c", "a"])
  }

  func testLookingBack() {
    func deck(_ highlights: JSONValue..., limit: Int = 5) -> [String] {
      library(("Bark", highlights)).highlightsToLookBackOn(limit, now: now, calendar: utc)
        .map(\.id)
    }
    let today = highlight("today", 30, ["lastReviewedAt": .number(daysAgo(0))])
    let new = highlight("new", 0.5)
    let never = highlight("never", 30, ["reviewIntent": .string("never")])
    let lately = highlight("lately", 30, ["lastReviewedAt": .number(daysAgo(3))])
    let long = highlight("long", 30, ["lastReviewedAt": .number(daysAgo(20))])
    XCTAssertEqual(
      deck(today, new, never, lately, long, highlight("unseen")), ["unseen", "long", "lately"])
    XCTAssertEqual(deck(lately, long, limit: 1), ["long"])
    XCTAssertEqual(deck(today, new), ["new"], "what's new only when there's nothing else")
    XCTAssertEqual(deck(today, never), [])
  }

  @MainActor
  func testWhatIsDoneToOneReachesTheServer() async throws {
    let server = FakeServer()
    var save = Save.sample("a")
    save.highlights = [highlight("x", 3, ["color": .string("yellow")]), highlight("y")]
    server.set(save)
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server, wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore(path: nil))
    try await model.load()
    await model.sync()
    let x = HighlightID(save: "a", id: "x")
    model.pin(x, true, now: now)
    model.tag(x, " Trees ", on: true)
    model.tag(x, "trees", on: true)
    model.tag(x, "bark", on: true)
    model.setPace(.soon, of: x)
    let undo = model.remove(HighlightID(save: "a", id: "y"))
    XCTAssertNil(model.library.highlight(HighlightID(save: "a", id: "y")))
    await model.sync()
    var after = try XCTUnwrap(server.save("a"))
    XCTAssertEqual(after.highlights.count, 1)
    XCTAssertEqual(after.highlight("x")?["pinnedAt"], .number(now.milliseconds))
    XCTAssertEqual(after.highlight("x")?["tags"], .array([.string("Trees"), .string("bark")]))
    XCTAssertEqual(after.highlight("x")?["reviewIntent"], .string("soon"))
    XCTAssertEqual(after.highlight("x")?["color"], .string("yellow"))
    undo()
    model.pin(x, false)
    model.tag(x, "TREES", on: false)
    model.tag(x, "bark", on: false)
    model.setPace(.later, of: x)
    await model.sync()
    after = try XCTUnwrap(server.save("a"))
    XCTAssertEqual(after.highlights.count, 2)
    for field in ["pinnedAt", "tags", "reviewIntent"] {
      XCTAssertNil(after.highlight("x")?[field], field)
    }
  }

  @MainActor
  func testOnePutBackIsPrivate() async throws {
    let server = FakeServer()
    var save = Save.sample("a")
    save.highlights = [
      highlight("x", 3, ["marginRkey": .string("3k"), "marginUri": .string("at://x")])
    ]
    server.set(save)
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server, wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore(path: nil))
    try await model.load()
    await model.sync()
    let x = HighlightID(save: "a", id: "x")
    XCTAssertEqual(model.library.highlight(x)?.isPublic, true)
    let undo = model.remove(x)
    // By the clock, it's put back after it was removed.
    try await Task.sleep(for: .milliseconds(5))
    undo()
    XCTAssertEqual(model.library.highlight(x)?.isPublic, false)
    XCTAssertNil(model.library.saves["a"]?.highlight("x")?["marginUri"])
  }
}
