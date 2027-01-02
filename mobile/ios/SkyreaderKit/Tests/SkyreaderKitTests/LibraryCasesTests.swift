import Foundation
import XCTest

@testable import SkyreaderKit

/// The cases the server runs too (shared/library/README.md).
final class LibraryCasesTests: XCTestCase {
  private struct Case: Decodable {
    struct After: Decodable {
      var saves: [JSONValue]?
      var collections: [JSONValue]?
      var gone: [String]?
    }
    var name: String
    var saves: [JSONValue]?
    var collections: [JSONValue]?
    var actions: [JSONValue]
    var refused: [Int]?
    var after: After
  }

  private let shared = URL(fileURLWithPath: #filePath)
    .appendingPathComponent("../../../../../../shared/library").standardized

  func testReadsAPageAsTheServerSendsIt() throws {
    let data = try Data(contentsOf: shared.appendingPathComponent("page.json"))
    let page = try JSONDecoder().decode(LibraryPage.self, from: data)
    let sent = try JSONDecoder().decode(JSONValue.self, from: data)
    XCTAssertEqual(page.saves.count, 2)
    let kept = try JSONValue(encoding: page)
    for list in ["saves", "collections"] {
      guard case .array(let sent) = sent[list], case .array(let kept) = kept[list] else {
        return XCTFail(list)
      }
      for (sent, kept) in zip(sent, kept) {
        guard case .object(let fields) = kept else { return XCTFail(list) }
        for (field, value) in fields { XCTAssertEqual(value, sent[field], field) }
      }
    }
  }

  func testLeavesOutASaveItCannotRead() throws {
    let page = try JSONDecoder().decode(
      LibraryPage.self,
      from: Data(
        #"""
        {"full": true, "saves": [{"rkey": 5}], "collections": [], "removedSaves": [],
         "removedCollections": [], "cursor": "1.2", "more": false}
        """#.utf8))
    XCTAssertEqual(page.saves, [])
    XCTAssertEqual(page.cursor, "1.2")
  }

  func testAPinGoesToTheSaveAPostBecomes() {
    XCTAssertEqual(
      Change.desk(save: "post", place: 1).moved(to: "a"), .desk(save: "a", place: 1))
  }

  func testEveryCase() throws {
    let folder = shared.appendingPathComponent("cases")
    let files = try FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil
    ).filter { $0.pathExtension == "json" }
    XCTAssertGreaterThan(files.count, 5)
    for file in files {
      for each in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
        try check(each, in: file.lastPathComponent)
      }
    }
  }

  private func check(_ each: Case, in file: String) throws {
    let name = "\(file): \(each.name)"
    var library = try library(each)
    for round in ["applied", "applied again"] {
      for (index, json) in each.actions.enumerated() {
        let accepted = (try? action(json, index)).map { library.apply($0) } ?? false
        XCTAssertEqual(
          accepted, !(each.refused ?? []).contains(index), "\(name), action \(index), \(round)")
      }
      let saves = library.saves.mapValues { try? JSONValue(encoding: $0) }
      let collections = library.collections.mapValues { try? JSONValue(encoding: $0) }
      for wanted in each.after.saves ?? [] {
        compare(saves[wanted["rkey"]!.string!] ?? nil, wanted, "\(name), \(round)")
      }
      for wanted in each.after.collections ?? [] {
        compare(collections[wanted["id"]!.string!] ?? nil, wanted, "\(name), \(round)")
      }
      for id in each.after.gone ?? [] {
        XCTAssertNil(library.saves[id], name)
        XCTAssertNil(library.collections[id], name)
      }
    }
  }

  private func compare(_ actual: JSONValue?, _ wanted: JSONValue, _ message: String) {
    guard let actual, case .object(let fields) = wanted else {
      return XCTFail("\(message): not there")
    }
    for (field, value) in fields {
      XCTAssertEqual(actual[field] ?? .null, value, "\(message): \(field)")
    }
  }

  /// What a case leaves out is empty, off or null.
  private func library(_ each: Case) throws -> Library {
    let collections = try (each.collections ?? []).enumerated().map { index, json in
      try json.filling([
        "name": .string("Untitled"), "position": .number(Double(index)), "pinned": .bool(false),
        "saves": .array([]),
      ]).decoded(ShelfCollection.self)
    }
    let saves = try (each.saves ?? []).map { json in
      let mine = collections.filter { $0.saves.contains(json["rkey"]!.string!) }.map(\.id)
      return try json.filling([
        "url": .string("https://example.com"), "contentType": .string("article"),
        "savedAt": .string("2026-01-01T00:00:00.000Z"),
        "shelved": .bool(!mine.isEmpty), "tags": .array([]), "readings": .array([]),
        "highlights": .array([]), "collections": .array(mine.map(JSONValue.string)),
      ]).decoded(Save.self)
    }
    var library = Library()
    library.take(
      LibraryPage(
        full: true, saves: saves, collections: collections, removedSaves: [],
        removedCollections: [], cursor: "", more: false))
    return library
  }

  /// As it would be after waiting in the phone's queue.
  private func action(_ json: JSONValue, _ index: Int) throws -> Action {
    let action = try json.filling(["id": .string("a\(index)")]).decoded(Action.self)
    let kept = try JSONValue(encoding: action)
    XCTAssertEqual(kept, json.filling(["id": .string("a\(index)")]))
    return try kept.decoded(Action.self)
  }
}

extension JSONValue {
  init(encoding value: some Encodable) throws {
    self = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
  }

  func filling(_ defaults: [String: JSONValue]) -> JSONValue {
    guard case .object(let fields) = self else { return self }
    return .object(defaults.merging(fields) { $1 })
  }

  func decoded<T: Decodable>(_ type: T.Type) throws -> T {
    try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
  }
}
