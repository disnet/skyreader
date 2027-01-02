import Foundation

/// What each action does to the phone's copy, as the server will do it to the reader's
/// library (`backend/src/services/library-actions.ts`). Both run `shared/library/cases`.
///
/// The later time wins for the archive, the Shelf, the Desk, reminders, places and each field of a
/// highlight; tags and readings add up; for the rest the last to arrive wins.

enum Clock: Hashable, Sendable {
  case archive(String)
  case shelve(String)
  /// Set only while it's off.
  case unshelved(String)
  case desk(String)
  case resurface(String)
  case filed(save: String, collection: String)
  case highlightRemoved(save: String, id: String)
  case highlightField(save: String, id: String, field: String)
}

private let maxTags = 10
private let maxTagLength = 64
private let maxCollections = 200
private let maxSavesInCollection = 2000

extension Library {
  public var hasRoomForCollections: Bool { collections.count < maxCollections }
}

extension Save {
  public var hasRoomForTags: Bool { tags.count < maxTags }
  public static func isTag(_ text: String) -> Bool {
    !text.trimmed.isEmpty && text.trimmed.utf16.count <= maxTagLength
  }
}

extension ShelfCollection {
  public var isFull: Bool { saves.count >= maxSavesInCollection }
}
/// Starts closer than this are one return to a piece.
let readingGap: Milliseconds = 14 * 24 * 60 * 60 * 1000

extension Library {
  /// False if the server would turn it down; then nothing changed.
  @discardableResult
  mutating func apply(_ action: Action) -> Bool {
    let at = action.at
    switch action.change {
    case .createCollection(let id, let name, let description):
      return createCollection(id, name, description)
    case .editCollection(let id, let edits): return editCollection(id, edits)
    case .deleteCollection(let id):
      for rkey in collections[id]?.saves ?? [] { leave(id, rkey) }
      collections[id] = nil
      return true
    case .orderCollection(let id, let rkeys):
      guard let collection = collections[id] else { return false }
      collections[id]?.saves = Self.ordered(collection.saves, first: rkeys)
      return true
    case .orderCollections(let ids):
      let order = Self.ordered(orderedCollections.map(\.id), first: ids)
      for (position, id) in order.enumerated() { collections[id]?.position = Double(position) }
      return true
    case .collect(let collection, let save, let on): return collect(collection, save, on, at)
    case .delete(let rkey):
      saves[rkey] = nil
      for id in collections.keys { collections[id]?.saves.removeAll { $0 == rkey } }
      return true

    case .archive(let rkey, let archived):
      return change(rkey) { save, clocks in
        guard Self.isLatest(at, over: save.archivedAt, .archive(rkey), &clocks) else { return true }
        save.archivedAt = archived ? at : nil
        // Off the Desk too, unless it was pinned since.
        if archived, Self.isLatest(at, .desk(rkey), &clocks) { save.deskPlace = nil }
        return true
      }
    case .shelve(let rkey, let shelved): return shelve(rkey, shelved, at)
    case .tag(let rkey, let tag, let on):
      return change(rkey) { save, _ in Self.setTag(tag, on, &save.tags) }
    case .desk(let rkey, let place):
      return change(rkey) { save, clocks in
        // Done since, which takes it off.
        if save.archivedAt ?? 0 > at { return true }
        if Self.isLatest(at, .desk(rkey), &clocks) { save.deskPlace = place }
        return true
      }
    case .resurface(let rkey, let time):
      return change(rkey) { save, clocks in
        if Self.isLatest(at, .resurface(rkey), &clocks) { save.resurfaceAt = time }
        return true
      }
    case .progress(let rkey, let index, let total):
      return change(rkey) { save, _ in
        guard index >= 0, total >= 0 else { return false }
        guard at >= save.progress?.lastReadAt ?? 0 else { return true }
        save.progress = .init(paragraphIndex: index, totalParagraphs: total, lastReadAt: at)
        return true
      }
    case .pdfPlace(let rkey, let place):
      return change(rkey) { save, _ in
        guard case .object(var place) = place, Self.isPlace(place) else { return false }
        guard at >= save.pdfPlace?["lastReadAt"]?.number ?? 0 else { return true }
        place["lastReadAt"] = .number(at)
        save.pdfPlace = .object(place)
        return true
      }
    case .reading(let rkey, let startedAt):
      return change(rkey) { save, _ in
        save.readings = Self.mergedStarts(save.readings + [min(startedAt, at)])
        return true
      }
    case .highlight(let rkey, let id, let highlight, let fields):
      return change(rkey) { save, clocks in
        guard let highlight else {
          guard !id.isEmpty else { return false }
          Self.removeHighlight(id, from: &save, at, &clocks)
          return true
        }
        guard !id.isEmpty, case .object(let new) = highlight, new["id"]?.string == id,
          fields?.isEmpty != true
        else { return false }
        Self.putHighlight(id, new, fields, in: &save, at, &clocks)
        return true
      }
    case .edit(let rkey, let edits):
      return change(rkey) { save, _ in Self.edit(&save, edits) }
    }
  }

  /// Does each in turn, at the time `time` makes of when what it changes was last changed.
  /// Answers with those that could be done.
  mutating func apply(
    _ changes: [Change], at time: (Milliseconds) -> Milliseconds
  ) -> [Action] {
    changes.compactMap {
      let action = Action($0, at: time(lastTime(of: $0)))
      return apply(action) ? action : nil
    }
  }

  /// When what this changes was last changed, as far as the phone knows.
  func lastTime(of change: Change) -> Milliseconds {
    switch change {
    case .archive(let rkey, _):
      max(
        saves[rkey]?.archivedAt ?? 0, clocks[.archive(rkey)] ?? 0, clocks[.desk(rkey)] ?? 0)
    case .shelve(let rkey, _): clocks[.shelve(rkey)] ?? 0
    case .desk(let rkey, _): max(saves[rkey]?.archivedAt ?? 0, clocks[.desk(rkey)] ?? 0)
    case .progress(let rkey, _, _): saves[rkey]?.progress?.lastReadAt ?? 0
    case .pdfPlace(let rkey, _): saves[rkey]?.pdfPlace?["lastReadAt"]?.number ?? 0
    default: 0
    }
  }

  private mutating func change(
    _ rkey: String, _ body: (inout Save, inout [Clock: Milliseconds]) -> Bool
  ) -> Bool {
    guard var save = saves[rkey], body(&save, &clocks) else { return false }
    saves[rkey] = save
    return true
  }

  /// Whether nothing later is known; then this is.
  private static func isLatest(
    _ at: Milliseconds, over known: Milliseconds? = nil, _ clock: Clock,
    _ clocks: inout [Clock: Milliseconds]
  ) -> Bool {
    guard at >= max(known ?? 0, clocks[clock] ?? 0) else { return false }
    clocks[clock] = at
    return true
  }

  // MARK: The Shelf and its collections

  private mutating func shelve(_ rkey: String, _ shelved: Bool, _ at: Milliseconds) -> Bool {
    guard var save = saves[rkey] else { return false }
    guard Self.isLatest(at, .shelve(rkey), &clocks) else { return true }
    clocks[.unshelved(rkey)] = shelved ? nil : at
    if !shelved {
      // Out of its collections too, but for one it was filed in since.
      let leaving = save.collections.filter {
        clocks[.filed(save: rkey, collection: $0)] ?? 0 <= at
      }
      for id in leaving { collections[id]?.saves.removeAll { $0 == rkey } }
      save.collections.removeAll { leaving.contains($0) }
    }
    save.shelved = shelved || !save.collections.isEmpty
    unfiled.remove(rkey)
    saves[rkey] = save
    return true
  }

  private mutating func leave(_ id: String, _ rkey: String) {
    guard saves[rkey]?.collections.contains(id) == true else { return }
    saves[rkey]?.collections.removeAll { $0 == id }
    if saves[rkey]?.collections.isEmpty == true { unfiled.insert(rkey) }
  }

  private mutating func collect(
    _ id: String, _ rkey: String, _ on: Bool, _ at: Milliseconds
  ) -> Bool {
    let filed = Clock.filed(save: rkey, collection: id)
    guard on else {
      if clocks[filed] ?? 0 <= at {
        collections[id]?.saves.removeAll { $0 == rkey }
        leave(id, rkey)
        // Whether it's on the Shelf by itself too, the server knows. It stays until told.
      }
      return true
    }
    guard let collection = collections[id], var save = saves[rkey] else { return false }
    if clocks[.unshelved(rkey)] ?? 0 > at || collection.saves.contains(rkey) { return true }
    guard !collection.isFull else { return false }
    collections[id]?.saves.append(rkey)
    let ids = Set(save.collections + [id])
    save.collections = orderedCollections.map(\.id).filter(ids.contains)
    save.shelved = true
    saves[rkey] = save
    clocks[filed] = at
    return true
  }

  private mutating func createCollection(
    _ id: String, _ name: String, _ description: String?
  ) -> Bool {
    let name = name.trimmed
    guard !name.isEmpty, name.utf16.count <= 100 else { return false }
    let description = description?.trimmed ?? ""
    guard description.utf16.count <= 1000 else { return false }
    if collections[id] != nil { return true }
    guard hasRoomForCollections else { return false }
    collections[id] = ShelfCollection(
      id: id, name: name, description: description.isEmpty ? nil : description,
      position: (collections.values.map(\.position).max() ?? -1) + 1, pinned: false, saves: [])
    return true
  }

  private mutating func editCollection(_ id: String, _ edits: [String: JSONValue]) -> Bool {
    guard var collection = collections[id], !edits.isEmpty else { return false }
    if let name = edits["name"] {
      guard let name = name.string?.trimmed, !name.isEmpty, name.utf16.count <= 100 else {
        return false
      }
      collection.name = name
    }
    if let description = edits["description"] {
      guard description == .null || description.string != nil else { return false }
      let text = description.string?.trimmed ?? ""
      guard text.utf16.count <= 1000 else { return false }
      collection.description = text.isEmpty ? nil : text
    }
    if let pinned = edits["pinned"] {
      guard case .bool(let pinned) = pinned else { return false }
      collection.pinned = pinned
    }
    collections[id] = collection
    return true
  }

  /// Those named first, the rest after as they were.
  private static func ordered(_ current: [String], first: [String]) -> [String] {
    var left = Set(current)
    let named = first.filter { left.remove($0) != nil }
    return named + current.filter(left.contains)
  }

  // MARK: What a save holds

  private static func setTag(_ raw: String, _ on: Bool, _ tags: inout [String]) -> Bool {
    let tag = raw.trimmed
    guard !tag.isEmpty, tag.utf16.count <= maxTagLength else { return false }
    guard on else {
      tags.removeAll { $0 == tag }
      return true
    }
    if tags.contains(tag) { return true }
    guard tags.count < maxTags else { return false }
    tags.append(tag)
    return true
  }

  private static func isPlace(_ place: [String: JSONValue]) -> Bool {
    guard let page = place["page"]?.number, page >= 1, page == page.rounded(),
      let down = place["at"]?.number, (0...1).contains(down)
    else { return false }
    guard let pages = place["pages"] else { return true }
    guard let pages = pages.number else { return false }
    return pages >= page && pages == pages.rounded()
  }

  private static func mergedStarts(_ starts: [Milliseconds]) -> [Milliseconds] {
    starts.sorted().reduce(into: []) { readings, start in
      if let last = readings.last, start - last < readingGap { return }
      readings.append(start)
    }
  }

  private static func edit(_ save: inout Save, _ edits: [String: JSONValue]) -> Bool {
    guard !edits.isEmpty else { return false }
    var edited = save
    for (field, value) in edits {
      guard value == .null || value.string != nil else { return false }
      let text = value.string?.trimmed ?? ""
      switch field {
      case "title":
        guard !text.isEmpty, text.utf16.count <= 500 else { return false }
        edited.title = text
      case "author":
        guard text.utf16.count <= 500 else { return false }
        edited.author = text.isEmpty ? nil : text
      // The server cuts one that's too long, and sends it back cut.
      case "description": edited.description = text.isEmpty ? nil : text
      case "publishedAt": edited.publishedAt = text.isEmpty ? nil : text
      default: return false
      }
    }
    save = edited
    return true
  }

  // MARK: Highlights

  private static func index(of id: String, in save: Save) -> Int? {
    save.highlights.firstIndex { $0["id"]?.string == id }
  }

  private static func removeHighlight(
    _ id: String, from save: inout Save, _ at: Milliseconds, _ clocks: inout [Clock: Milliseconds]
  ) {
    // Added since: this is an older removal, arriving late.
    if clocks[.highlightField(save: save.rkey, id: id, field: "id")] ?? 0 > at { return }
    save.highlights.removeAll { $0["id"]?.string == id }
    let removed = Clock.highlightRemoved(save: save.rkey, id: id)
    clocks[removed] = max(at, clocks[removed] ?? 0)
  }

  /// Added whole, or edited in `fields`. A field goes to whoever set it last; a removal beats
  /// any edit, and only adding it again later beats a removal.
  private static func putHighlight(
    _ id: String, _ new: [String: JSONValue], _ fields: [String]?, in save: inout Save,
    _ at: Milliseconds, _ clocks: inout [Clock: Milliseconds]
  ) {
    func clock(_ field: String) -> Clock { .highlightField(save: save.rkey, id: id, field: field) }
    let removed = Clock.highlightRemoved(save: save.rkey, id: id)
    guard let index = index(of: id, in: save), case .object(var highlight) = save.highlights[index]
    else {
      if let removedAt = clocks[removed], fields != nil || at <= removedAt { return }
      clocks[removed] = nil
      save.highlights.append(.object(new))
      for field in new.keys { clocks[clock(field)] = at }
      return
    }
    for field in fields ?? Array(new.keys) where at >= clocks[clock(field)] ?? 0 {
      if field != "id" { highlight[field] = new[field] }
      clocks[clock(field)] = at
    }
    save.highlights[index] = .object(highlight)
  }
}

extension String {
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
