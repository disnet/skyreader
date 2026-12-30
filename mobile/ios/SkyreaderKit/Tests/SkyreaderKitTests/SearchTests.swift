import Foundation
import XCTest

@testable import SkyreaderKit

@MainActor
final class SearchTests: XCTestCase {
  private let server = FakeServer()

  private func synced(_ store: LibraryStore? = nil) async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let model = LibraryModel(client: client, store: try store ?? LibraryStore(path: nil))
    try await model.load()
    await model.sync()
    await model.fetchTexts()
    await model.prepareSearch()
    return model
  }

  private func found(_ text: String, _ model: LibraryModel) async -> [String] {
    await model.search(text).hits.map(\.rkey)
  }

  private func highlight(_ words: String, note: String? = nil) -> JSONValue {
    var highlight: [String: JSONValue] = [
      "id": .string(words), "createdAt": .number(1),
      "selector": .object(["type": .string("TextQuoteSelector"), "exact": .string(words)]),
    ]
    highlight["note"] = note.map(JSONValue.string)
    return .object(highlight)
  }

  func testATextIsItsWordsWithoutTheMarkup() {
    XCTAssertEqual(
      SearchText(
        html: """
          <h1>Tides</h1><p title="a > b">Sal<b>t</b>&nbsp;&amp; li&shy;ght, 5 < 6</p>\
          <!-- not > this --><script>nor("<p>this")</script><STYLE>p{}</STYLE>caf&eacute;
          """
      ).plain, "Tides Salt & light, 5 < 6 café")
    XCTAssertEqual(SearchText(html: "a<p title=\"").plain, "a")
    XCTAssertEqual(SearchText(html: "a<!-->b").plain, "ab")
    XCTAssertEqual(SearchText("Cafe\u{301} O’Neill—ＡＢ").folded, " cafe o neill ab ")
    XCTAssertEqual(SearchText("Straße ﬁrst, 新しいiPhoneを").folded, " strasse first 新しい iphone を ")
  }

  func testWhatIsTyped() {
    let query = SearchQuery(" Tidal “the sea” -wind -\"old boats\" tid* - ")
    XCTAssertEqual(query?.wanted.map(\.folded), ["tidal", "the sea", "tid"])
    XCTAssertEqual(query?.unwanted.map(\.folded), ["wind", "old boats"])
    XCTAssertNil(SearchQuery(" -wind "))
    XCTAssertEqual(SearchQuery("salt & light")?.wanted.map(\.folded), ["salt", "light"])
    XCTAssertEqual(SearchQuery.forServer(" “the sea” wat "), "\"the sea\" wat*")
    XCTAssertEqual(SearchQuery.forServer("wat “the sea"), "wat \"the sea")
    XCTAssertEqual(SearchQuery.forServer("wat -wind"), "wat -wind")
  }

  func testTheWordsOfATextAreFound() async throws {
    server.set(.sample("a"), .sample("b"), .sample("c", title: "Heartland"))
    server.texts = [
      "a": "<p>The art of tidal energy</p>", "b": "<p>Energy, and the parts of a glacier’s heart</p>",
      "c": "<p>潮の満ち引き</p>",
    ]
    let model = try await synced()
    server.isOffline = true
    let art = await found("art", model)
    XCTAssertEqual(art, ["c", "a"], "in a title's words, but only where a text's begin")
    let both = await found("ENERGY gla", model)
    XCTAssertEqual(both, ["b"])
    let phrase = await found("\"tidal energy\"", model)
    XCTAssertEqual(phrase, ["a"])
    let without = await found("energy -glacier", model)
    XCTAssertEqual(without, ["a"])
    let part = await found("energy -tid", model)
    XCTAssertEqual(part, ["b", "a"], "only a whole word is kept out")
    let unspaced = await found("満ち", model)
    XCTAssertEqual(unspaced, ["c"])
    let split = await found("title tidal", model)
    XCTAssertEqual(split, ["a"], "one in its title, one in its text")
    let nothing = await found("tidal boats", model)
    XCTAssertEqual(nothing, [])
  }

  func testHighlightsAndNotesComeBeforeTexts() async throws {
    var marked = Save.sample("a", savedAt: "2026-01-01")
    marked.highlights = [highlight("Bark heals slowly"), highlight("Rings", note: "Like a tide")]
    let titled = Save.sample("b", title: "Tide tables", savedAt: "2026-01-02")
    server.set(marked, titled, .sample("c", savedAt: "2026-01-03"))
    server.texts = ["c": "<p>A tide</p>"]
    let model = try await synced()
    let hits = await model.search("tide").hits
    XCTAssertEqual(hits.map(\.rkey), ["b", "a", "c"])
    XCTAssertNil(hits[0].passage)
    XCTAssertEqual(hits[1].passage?.source, .note)
    XCTAssertEqual(
      hits[2].passage?.runs, ["A ", "tide"].map { .init(text: $0, match: $0 == "tide") })
    let bark = await model.search("heals").hits
    XCTAssertEqual(bark.first?.passage?.source, .highlight)
  }

  func testAHighlightIsFoundByItsTags() async throws {
    var save = Save.sample("a")
    guard case .object(var tagged) = highlight("Bark heals") else { return XCTFail() }
    tagged["tags"] = .array([.string("slow")])
    save.highlights = [.object(tagged)]
    server.set(save, .sample("b"))
    let model = try await synced()
    func words(_ text: String) async -> [String?] {
      await model.search(text).hits.map { $0.passage?.runs.map(\.text).joined() }
    }
    let byTag = await words("slow bark")
    XCTAssertEqual(byTag, ["Bark heals #slow"])
    let byWords = await words("bark")
    XCTAssertEqual(byWords, ["Bark heals"])
  }

  func testAPassageIsCutBetweenWordsAroundTheMatch() async throws {
    let filler = String(repeating: "Wörter 🌊 über das Meer. ", count: 40)
    server.set(.sample("a"))
    server.texts = ["a": "<p>\(filler)Then the Glaciers came. \(filler)</p>"]
    let model = try await synced()
    let runs = await model.search("glac").hits.first?.passage?.runs ?? []
    XCTAssertEqual(runs.filter(\.match).map(\.text), ["Glac"])
    let text = runs.map(\.text).joined()
    XCTAssertTrue(text.contains("Then the Glaciers came."), text)
    XCTAssertTrue(text.hasPrefix("…") && text.hasSuffix("…"), text)
    XCTAssertLessThan(text.count, 210)
  }

  func testATextIsSearchedAsItIsNow() async throws {
    server.set(.sample("a"))
    server.texts = ["a": "old words"]
    let model = try await synced()
    var changed = Save.sample("a")
    changed.updatedAt = "2026-02-02"
    server.set(changed)
    server.texts = ["a": "new words"]
    await model.sync()
    await model.fetchTexts()
    let stale = await found("old", model)
    XCTAssertEqual(stale, [])
    let first = await model.prepareSearch()
    let second = await model.prepareSearch()
    XCTAssertEqual([first, second], [true, false])
    let new = await found("new", model)
    XCTAssertEqual(new, ["a"])
    server.remove("a")
    await model.sync()
    let gone = try model.store.find(SearchQuery("words")!)
    XCTAssertTrue(gone.isEmpty)
  }

  func testWhatTheServerFinds() async throws {
    var post = Save.sample("post")
    post.itemGuid = "https://example.org/?p=1"
    var archived = Save.sample("old")
    archived.archivedAt = 1
    server.set(post, archived, .sample("page"), .sample("own"))
    let model = try await synced()
    XCTAssertTrue(model.hasTextsElsewhere)
    let found = [
      ("https://example.org/?p=1", "https://example.org/1"),
      ("at://did:plc:a/app.skyreader.feed.saved/old", "https://moved.example"),
      ("saved:own", "https://example.com/own"), ("elsewhere", "https://example.com/page"),
      ("saved:gone", "https://example.com/gone"), ("saved:own", "https://example.com/own"),
    ].map { key, url in
      #"{"itemKey": "\#(key)", "url": "\#(url)", "title": "x", "snippet": [{"text": "a ", "match": false}, {"text": "tide", "match": true}]}"#
    }
    server.next = [(200, #"{"results": [\#(found.joined(separator: ","))], "total": 6, "index": {"items": 6, "building": true}}"#)]
    let answer = await model.searchServer("the tid")
    XCTAssertEqual(answer?.isWhole, false)
    XCTAssertEqual(answer?.hits.map(\.rkey), ["post", "old", "own", "page"])
    XCTAssertEqual(answer?.hits.first?.passage?.runs.map(\.match), [false, true])
    XCTAssertEqual(server.requests.last?.url?.query, "kind=saved&limit=50&offset=0&q=the%20tid*")

    server.next = [(403, #"{"error": "Search is a Supporter feature"}"#)]
    let refused = await model.searchServer("tide")
    XCTAssertTrue(refused == nil)
    server.isOffline = true
    let offline = await model.searchServer("tide")
    XCTAssertTrue(offline == nil)
  }

  func testSignsAndOtherSpellings() async throws {
    var street = Save.sample("street", title: "Die Straße nach Rom")
    street.highlights = [highlight("tides, storms & \u{201C}salt\u{201D}")]
    server.set(
      street, .sample("cats", title: "Cats of Rome"), .sample("c", title: "Modern C++ tips"),
      .sample("sea", title: "Ocean 🌊 day"), .sample("japan"))
    server.texts = ["japan": "<p>新しいiPhoneのカメラ — a “good, cheap” one</p>"]
    let model = try await synced()
    for (typed, rkeys) in [
      ("C++", ["c"]), ("🌊", ["sea"]), ("strasse", ["street"]), ("straße", ["street"]),
      ("\"storms & salt\"", ["street"]), ("iphone", ["japan"]), ("iPhoneの", ["japan"]),
      ("カメラ", ["japan"]), ("\"good cheap\"", ["japan"]), ("\"cheap good\"", []),
    ] {
      let found = await found(typed, model)
      XCTAssertEqual(found, rkeys, typed)
    }
    let passage = await model.search("camera カメラ iphone").hits
    XCTAssertEqual(passage, [])
    let runs = await model.search("iphone").hits.first?.passage?.runs
    XCTAssertEqual(runs?.filter(\.match).map(\.text), ["iPhone"])
  }

  func testAPassageFarIntoATextWithManySigns() async throws {
    server.set(.sample("a"), .sample("b"))
    server.texts = [
      "a": String(repeating: "— “so,” … ", count: 3000) + "a lighthouse",
      "b": String(repeating: "Maßstäbe großer Straßen ", count: 1000) + "a lighthouse",
    ]
    let model = try await synced()
    for hit in await model.search("lighthouse").hits {
      XCTAssertEqual(hit.passage?.runs.filter(\.match).map(\.text), ["lighthouse"], hit.rkey)
    }
  }

  func testWhatIsUnwantedIsSaidForTheServersFinds() async throws {
    var save = Save.sample("a", title: "Energy")
    save.description = "About wind"
    server.set(save, .sample("b", title: "Energy"))
    let model = try await synced()
    XCTAssertTrue(model.hasTextsElsewhere == false, "known to have none")
    let finds = await model.search("energy -wind")
    XCTAssertEqual(finds.hits.map(\.rkey), ["b"])
    XCTAssertEqual(finds.unwanted, ["a"])
  }

  func testTheServersFindsComeInPages() async throws {
    server.set(.sample("a"), .sample("b"))
    let model = try await synced()
    server.next = ["a", "b"].map {
      (200, #"{"results": [{"itemKey": "saved:\#($0)", "url": null, "snippet": []}], "total": 2, "index": {"items": 2, "building": false}}"#)
    }
    let answer = await model.searchServer("title")
    XCTAssertEqual(answer?.hits.map(\.rkey), ["a", "b"])
    XCTAssertEqual(answer?.isWhole, true)
  }
}
