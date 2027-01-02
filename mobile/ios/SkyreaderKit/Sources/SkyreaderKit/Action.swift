import Foundation

/// One thing the reader did, as `POST /api/library/actions` takes it. It's applied to the
/// phone's own copy at once (Library+Actions.swift) and sent when there's a connection.
public struct Action: Hashable, Sendable {
  /// A UUID: an id the server has seen is an action already done, whichever device sent it.
  public var id: String
  public var at: Milliseconds
  public var change: Change

  public init(_ change: Change, id: String = UUID().uuidString.lowercased(), at: Milliseconds) {
    self.id = id
    self.at = at
    self.change = change
  }
}

public enum Change: Hashable, Sendable {
  case archive(save: String, Bool)
  case shelve(save: String, Bool)
  case tag(save: String, String, on: Bool)
  /// Pinned to the Desk, there; or off it (nil).
  case desk(save: String, place: Double?)
  case resurface(save: String, at: Milliseconds?)
  case progress(save: String, paragraphIndex: Int, totalParagraphs: Int)
  /// `place` is `{page, at, pages?}`, `at` being how far down the page, 0 to 1.
  case pdfPlace(save: String, place: JSONValue)
  case reading(save: String, startedAt: Milliseconds)
  /// Added, or removed (nil); or edited, in these fields only.
  case highlight(save: String, id: String, JSONValue?, fields: [String]?)
  /// Any of title, author, description and publishedAt; null clears one.
  case edit(save: String, [String: JSONValue])
  case delete(save: String)
  case createCollection(id: String, name: String, description: String?)
  /// Any of name, description and pinned.
  case editCollection(id: String, [String: JSONValue])
  case deleteCollection(id: String)
  case orderCollection(id: String, saves: [String])
  case orderCollections([String])
  case collect(collection: String, save: String, on: Bool)
}

extension Action: Codable {
  private enum Key: String, CodingKey {
    case id, at, type, save, collection
    case archived, shelved, tag, on, resurfaceAt, paragraphIndex, totalParagraphs, place
    case startedAt, highlightId, highlight, fields
    case title, author, description, publishedAt, name, pinned, saves, collections
  }
  private static let editable: [Key] = [.title, .author, .description, .publishedAt]
  private static let collectionEditable: [Key] = [.name, .description, .pinned]

  public init(from decoder: Decoder) throws {
    let json = try decoder.container(keyedBy: Key.self)
    func get<T: Decodable>(_ key: Key, _ type: T.Type = T.self) throws -> T {
      try json.decode(T.self, forKey: key)
    }
    /// Those that are there, null included.
    func present(_ keys: [Key]) throws -> [String: JSONValue] {
      try keys.reduce(into: [:]) { found, key in
        if json.contains(key) { found[key.rawValue] = try get(key, JSONValue.self) }
      }
    }
    id = try get(.id)
    at = try get(.at)
    switch try get(.type, String.self) {
    case "archive": change = .archive(save: try get(.save), try get(.archived))
    case "shelve": change = .shelve(save: try get(.save), try get(.shelved))
    case "tag": change = .tag(save: try get(.save), try get(.tag), on: try get(.on))
    case "desk": change = .desk(save: try get(.save), place: try get(.place))
    case "resurface": change = .resurface(save: try get(.save), at: try get(.resurfaceAt))
    case "progress":
      change = .progress(
        save: try get(.save), paragraphIndex: try get(.paragraphIndex),
        totalParagraphs: try get(.totalParagraphs))
    case "pdfPlace": change = .pdfPlace(save: try get(.save), place: try get(.place))
    case "reading": change = .reading(save: try get(.save), startedAt: try get(.startedAt))
    case "highlight":
      let highlight: JSONValue = try get(.highlight)
      change = .highlight(
        save: try get(.save), id: try get(.highlightId),
        highlight == .null ? nil : highlight,
        fields: try json.decodeIfPresent([String].self, forKey: .fields))
    case "edit": change = .edit(save: try get(.save), try present(Self.editable))
    case "delete": change = .delete(save: try get(.save))
    case "createCollection":
      change = .createCollection(
        id: try get(.collection), name: try get(.name),
        description: try json.decodeIfPresent(String.self, forKey: .description))
    case "editCollection":
      change = .editCollection(id: try get(.collection), try present(Self.collectionEditable))
    case "deleteCollection": change = .deleteCollection(id: try get(.collection))
    case "orderCollection":
      change = .orderCollection(id: try get(.collection), saves: try get(.saves))
    case "orderCollections": change = .orderCollections(try get(.collections))
    case "collect":
      change = .collect(
        collection: try get(.collection), save: try get(.save), on: try get(.on))
    case let type:
      throw DecodingError.dataCorruptedError(
        forKey: .type, in: json, debugDescription: "Unknown action \(type)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var json = encoder.container(keyedBy: Key.self)
    func put(_ type: String, save: String? = nil, collection: String? = nil) throws {
      try json.encode(type, forKey: .type)
      try json.encodeIfPresent(save, forKey: .save)
      try json.encodeIfPresent(collection, forKey: .collection)
    }
    func put(_ edits: [String: JSONValue]) throws {
      for (name, value) in edits {
        if let key = Key(rawValue: name) { try json.encode(value, forKey: key) }
      }
    }
    try json.encode(id, forKey: .id)
    try json.encode(at, forKey: .at)
    switch change {
    case .archive(let save, let archived):
      try put("archive", save: save)
      try json.encode(archived, forKey: .archived)
    case .shelve(let save, let shelved):
      try put("shelve", save: save)
      try json.encode(shelved, forKey: .shelved)
    case .tag(let save, let tag, let on):
      try put("tag", save: save)
      try json.encode(tag, forKey: .tag)
      try json.encode(on, forKey: .on)
    case .desk(let save, let place):
      try put("desk", save: save)
      // Null is an answer here: off it.
      try json.encode(place, forKey: .place)
    case .resurface(let save, let at):
      try put("resurface", save: save)
      // Null is an answer here: not to come back.
      try json.encode(at, forKey: .resurfaceAt)
    case .progress(let save, let paragraphIndex, let totalParagraphs):
      try put("progress", save: save)
      try json.encode(paragraphIndex, forKey: .paragraphIndex)
      try json.encode(totalParagraphs, forKey: .totalParagraphs)
    case .pdfPlace(let save, let place):
      try put("pdfPlace", save: save)
      try json.encode(place, forKey: .place)
    case .reading(let save, let startedAt):
      try put("reading", save: save)
      try json.encode(startedAt, forKey: .startedAt)
    case .highlight(let save, let id, let highlight, let fields):
      try put("highlight", save: save)
      try json.encode(id, forKey: .highlightId)
      try json.encode(highlight, forKey: .highlight)
      try json.encodeIfPresent(fields, forKey: .fields)
    case .edit(let save, let edits):
      try put("edit", save: save)
      try put(edits)
    case .delete(let save): try put("delete", save: save)
    case .createCollection(let id, let name, let description):
      try put("createCollection", collection: id)
      try json.encode(name, forKey: .name)
      try json.encodeIfPresent(description, forKey: .description)
    case .editCollection(let id, let edits):
      try put("editCollection", collection: id)
      try put(edits)
    case .deleteCollection(let id): try put("deleteCollection", collection: id)
    case .orderCollection(let id, let saves):
      try put("orderCollection", collection: id)
      try json.encode(saves, forKey: .saves)
    case .orderCollections(let ids):
      try put("orderCollections")
      try json.encode(ids, forKey: .collections)
    case .collect(let collection, let save, let on):
      try put("collect", save: save, collection: collection)
      try json.encode(on, forKey: .on)
    }
  }
}
