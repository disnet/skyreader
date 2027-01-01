import Foundation

/// Unix milliseconds, as the server counts.
public typealias Milliseconds = Double

extension Date {
  public var milliseconds: Milliseconds { (timeIntervalSince1970 * 1000).rounded() }
}

/// A save as `GET /api/library/sync` sends it: its details, and what the reader did with it.
/// Mirrors `LibrarySave` in `backend/src/services/library-sync.ts`.
public struct Save: Codable, Hashable, Identifiable, Sendable {
  public struct Progress: Codable, Hashable, Sendable {
    public var paragraphIndex: Int
    public var totalParagraphs: Int
    public var lastReadAt: Milliseconds
  }

  public var rkey: String
  public var url: String
  public var title: String?
  public var author: String?
  public var description: String?
  public var contentType: String
  public var domain: String?
  public var image: String?
  public var wordCount: Int?
  public var publishedAt: String?
  public var savedAt: String
  /// The post it's of, if it was saved from a site the reader follows (`SitePost.id`).
  public var itemGuid: String?
  /// Changes when the text or the details do.
  public var updatedAt: String?

  public var archivedAt: Milliseconds?
  public var shelved: Bool
  public var tags: [String]
  /// Where it stands on the Desk, if it's pinned there: the lower, the further left.
  public var deskPlace: Double?
  public var resurfaceAt: Milliseconds?
  public var progress: Progress?
  public var pdfPlace: JSONValue?
  public var readings: [Milliseconds]
  public var highlights: [JSONValue]
  public var collections: [String]

  public var id: String { rkey }
  public var isArchived: Bool { archivedAt != nil }

  public func highlight(_ id: String) -> JSONValue? { highlights.first { $0["id"]?.string == id } }
}

/// Mirrors `LibraryCollection` in the same file.
public struct ShelfCollection: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var name: String
  public var description: String?
  public var position: Double
  public var pinned: Bool
  /// rkeys, in order.
  public var saves: [String]
}

/// One answer of `GET /api/library/sync`.
public struct LibraryPage: Codable, Sendable {
  /// The start of the whole library: drop any copy before taking this in.
  public var full: Bool
  public var saves: [Save]
  public var collections: [ShelfCollection]
  public var removedSaves: [String]
  public var removedCollections: [String]
  public var cursor: String
  /// Ask again now.
  public var more: Bool
}

extension LibraryPage {
  public init(from decoder: Decoder) throws {
    let json = try decoder.container(keyedBy: CodingKeys.self)
    full = try json.decode(Bool.self, forKey: .full)
    // One the app can't read is left out, or it would hold up everything after it.
    saves = try json.decode([Readable<Save>].self, forKey: .saves).compactMap(\.value)
    collections = try json.decode([Readable<ShelfCollection>].self, forKey: .collections)
      .compactMap(\.value)
    removedSaves = try json.decode([String].self, forKey: .removedSaves)
    removedCollections = try json.decode([String].self, forKey: .removedCollections)
    cursor = try json.decode(String.self, forKey: .cursor)
    more = try json.decode(Bool.self, forKey: .more)
  }

  private struct Readable<Value: Decodable>: Decodable {
    var value: Value?
    init(from decoder: Decoder) { value = try? Value(from: decoder) }
  }
}

public struct Library: Sendable {
  public internal(set) var saves: [String: Save] = [:]
  public internal(set) var collections: [String: ShelfCollection] = [:]
  /// When this phone last did each thing, for actions that come out of order.
  var clocks: [Clock: Milliseconds] = [:]
  /// Just out of the last collection they were in. Whether they were put on the Shelf by hand
  /// as well, only the server knows, so until it has said they aren't among what's `kept`.
  var unfiled: Set<String> = []

  public init() {}

  mutating func take(_ page: LibraryPage) {
    if page.full { self = Library() }
    for save in page.saves {
      saves[save.rkey] = save
      unfiled.remove(save.rkey)
    }
    for collection in page.collections { collections[collection.id] = collection }
    for rkey in page.removedSaves { saves[rkey] = nil }
    for id in page.removedCollections { collections[id] = nil }
  }

  /// In the reader's order.
  public var orderedCollections: [ShelfCollection] {
    collections.values.sorted { ($0.position, $0.id) < ($1.position, $1.id) }
  }
}
