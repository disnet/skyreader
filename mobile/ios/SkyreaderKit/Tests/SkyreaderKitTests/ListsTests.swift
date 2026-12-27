import XCTest

@testable import SkyreaderKit

final class ListsTests: XCTestCase {
  func testADescriptionIsSearchedWithoutItsMarkup() {
    var save = Save.sample("a")
    XCTAssertNil(save.plainDescription)
    save.description = " "
    XCTAssertNil(save.plainDescription)
    save.description = "<p>5 < 6, <a href=\"/x\">she</a> said</p>"
    XCTAssertEqual(save.plainDescription, "5 < 6, she said")
    save.description = "On the &quot;sea&quot;,\n  and lamps"
    XCTAssertEqual(save.plainDescription, "On the \"sea\", and lamps")
  }

  func testPinnedCollectionsComeFirst() {
    var library = Library()
    for (position, id) in ["a", "b", "c"].enumerated() {
      library.collections[id] = ShelfCollection(
        id: id, name: id, position: Double(position), pinned: id == "c", saves: [])
    }
    XCTAssertEqual(library.shelfCollections.map(\.id), ["c", "a", "b"])
  }

  func testCollectionsAreFoundByTheWordsInTheirNames() {
    var library = Library()
    for (position, name) in ["Trees", "Café notes", "Notes on trees"].enumerated() {
      library.collections[name] = ShelfCollection(
        id: name, name: name, position: Double(position), pinned: position == 2, saves: [])
    }
    XCTAssertEqual(
      library.shelfCollections(matching: "tree").map(\.id), ["Notes on trees", "Trees"])
    XCTAssertEqual(library.shelfCollections(matching: " NOTES cafe").map(\.id), ["Café notes"])
    XCTAssertEqual(library.shelfCollections(matching: " ").count, 3)
    XCTAssertEqual(library.shelfCollections(matching: "seeds"), [])
  }

  func testTagsAreCountedAndFound() {
    var library = Library()
    for (rkey, tags) in [("a", ["trees", "Café"]), ("b", ["trees"]), ("c", [])] {
      library.saves[rkey] = .sample(rkey)
      library.saves[rkey]?.tags = tags
    }
    XCTAssertEqual(library.tags().map(\.name), ["Café", "trees"])
    XCTAssertEqual(library.tags().map(\.count), [1, 2])
    XCTAssertEqual(library.tags(matching: "CAFE").map(\.name), ["Café"])
    XCTAssertEqual(library.tags(matching: "seeds").map(\.name), [])
  }

  func testTheFirstOfEachSite() {
    let saves = ["x", "x", "y", nil, nil, "z", "w"].enumerated().map { place, domain in
      var save = Save.sample("\(place)")
      save.domain = domain
      return save
    }
    XCTAssertEqual(saves.firstOfEachSite(4).map(\.rkey), ["0", "2", "3", "4"])
    XCTAssertEqual(saves.firstOfEachSite(9).map(\.rkey), ["0", "2", "3", "4", "5", "6"])
    XCTAssertEqual([].firstOfEachSite(4), [])
  }

  func testMinutesLeft() {
    var save = Save.sample("a")
    XCTAssertNil(save.minutesLeft)
    save.wordCount = 2000
    XCTAssertEqual(save.minutesLeft, 10)
    save.progress = .init(paragraphIndex: 29, totalParagraphs: 40, lastReadAt: 1)
    XCTAssertEqual(save.minutesLeft, 3)
    save.progress?.paragraphIndex = 39
    XCTAssertEqual(save.minutesLeft, 1)
    XCTAssertEqual(save.minutesLeft(from: 0.25), 8, "wherever it was left")
  }

  func testLongTimesAreInHours() {
    XCTAssertEqual(
      [1, 59, 60, 90, 198].map(Save.duration), ["1m", "59m", "1h", "1h 30m", "3h 18m"])
  }

  func testSearchFindsEveryWordWhereverItIs() {
    var one = Save.sample("one", title: "The Café at Night", savedAt: "2026-01-02")
    one.author = "Ana Pérez"
    var two = Save.sample("two", title: "Night trains", savedAt: "2026-01-03")
    two.domain = "rails.example"
    two.description = "A cafe on wheels"
    two.archivedAt = 1
    var library = Library()
    library.saves = ["one": one, "two": two]
    XCTAssertEqual(library.search("CAFE night").map(\.rkey), ["two", "one"])
    XCTAssertEqual(library.search("perez").map(\.rkey), ["one"])
    XCTAssertEqual(library.search("rails").map(\.rkey), ["two"])
    XCTAssertEqual(library.search("night boat").map(\.rkey), [])
    one.title = "Don't look back"
    two.title = "I don’t know"
    library.saves = ["one": one, "two": two]
    XCTAssertEqual(library.search("don’t").count, 2)
    XCTAssertEqual(library.search("don't").count, 2)
    XCTAssertEqual(library.search("  ").map(\.rkey), [])
  }
}
