import Foundation

/// A highlight as the lists of them show it.
public struct KeptHighlight: Hashable, Identifiable, Sendable {
  public let id: HighlightID
  /// The passage as it's read: a line per block, and no spaces but between words.
  public let words: String
  public let note: String?
  public let tags: [String]
  public let createdAt: Milliseconds
  public let pinnedAt: Milliseconds?
  /// On Margin.
  public let isPublic: Bool
  public let pace: ReviewPace

  /// Nil for one with no words to show, or that can't be found in its text.
  init?(_ json: JSONValue, in save: String) {
    guard json.hasWords, let id = json["id"]?.string, let exact = json["selector"]?["exact"]?.string
    else { return nil }
    self.id = HighlightID(save: save, id: id)
    words =
      json["passage"]?.string ?? exact.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    note = json["note"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    if case .array(let tags) = json["tags"] {
      self.tags = tags.compactMap(\.string)
    } else {
      tags = []
    }
    createdAt = json["createdAt"]?.number ?? 0
    pinnedAt = json["pinnedAt"]?.number
    isPublic = json["marginRkey"]?.string != nil
    pace = json["reviewIntent"]?.string.flatMap(ReviewPace.init) ?? .later
  }

  func hasTag(_ tag: String) -> Bool { tags.contains { $0.lowercased() == tag.lowercased() } }
}

/// How soon the reader wants to see a highlight again. `later` is the usual.
public enum ReviewPace: String, CaseIterable, Sendable { case soon, later, someday, never }

/// A save, and those of its highlights a list has.
public struct HighlightedSave: Identifiable, Sendable {
  public let save: Save
  /// In the order they were made, which is about the order of the text.
  public let highlights: [KeptHighlight]
  public var id: String { save.rkey }
}

public enum HighlightSort: String, CaseIterable, Sendable { case newest, oldest, title }

/// Only some of the highlights.
public enum HighlightFilter: Hashable, Sendable {
  case noted, published
  case tag(String)

  /// A tag is the same one however it's cased.
  public func isSame(as other: HighlightFilter) -> Bool {
    if case (.tag(let a), .tag(let b)) = (self, other) { return a.lowercased() == b.lowercased() }
    return self == other
  }

  func has(_ highlight: KeptHighlight) -> Bool {
    switch self {
    case .noted: highlight.note != nil
    case .published: highlight.isPublic
    case .tag(let tag): highlight.hasTag(tag)
    }
  }
}

/// The page of highlights, by the web app's rules (`frontend/src/lib/utils/highlightLibrary.ts`).
extension Library {
  /// All of them, by the save they're in. Only those with each of the words in them, their note,
  /// their tags or where they're from, if there are any.
  public func highlighted(
    matching text: String = "", only filter: HighlightFilter? = nil,
    sort: HighlightSort = .newest
  ) -> [HighlightedSave] {
    let words = text.searchWords
    var found: [(item: HighlightedSave, first: Milliseconds, last: Milliseconds)] = []
    for save in saves.values where !save.highlights.isEmpty {
      var highlights = save.keptHighlights.filter { filter?.has($0) ?? true }
      if !words.isEmpty, !highlights.isEmpty {
        let source = [save.displayTitle, save.author, save.domain].compactMap { $0 }
          .joined(separator: "\n").foldedForSearch
        let left = words.filter { !source.contains($0) }
        highlights = highlights.filter { highlight in
          let own = ([highlight.words, highlight.note ?? ""] + highlight.tags)
            .joined(separator: "\n").foldedForSearch
          return left.allSatisfy(own.contains)
        }
      }
      highlights.sort { ($0.createdAt, $0.id.id) < ($1.createdAt, $1.id.id) }
      guard let first = highlights.first, let last = highlights.last else { continue }
      found.append(
        (HighlightedSave(save: save, highlights: highlights), first.createdAt, last.createdAt))
    }
    switch sort {
    case .newest: found.sort { ($0.last, $0.item.id) > ($1.last, $1.item.id) }
    case .oldest: found.sort { ($0.first, $0.item.id) < ($1.first, $1.item.id) }
    case .title:
      let titled = found.map { ($0, $0.item.save.displayTitle) }
      found = titled.sorted {
        let order = $0.1.localizedStandardCompare($1.1)
        return order == .orderedSame ? $0.0.item.id < $1.0.item.id : order == .orderedAscending
      }.map(\.0)
    }
    return found.map(\.item)
  }

  public func highlight(_ id: HighlightID) -> KeptHighlight? {
    saves[id.save]?.highlight(id.id).flatMap { KeptHighlight($0, in: id.save) }
  }

  /// Those to look back on today, the first to be seen first, by the rules of the web app's
  /// review deck. None once all have been seen today.
  public func highlightsToLookBackOn(
    _ limit: Int = 5, now: Date = .now, calendar: Calendar = .current
  ) -> [HighlightID] {
    let due = turns(now: now, calendar: calendar).filter { $0.turn.held < Self.seenToday }
    // Those made in the last day only when there's nothing else.
    let seasoned = due.filter { $0.turn.held == 0 }
    return (seasoned.isEmpty ? due : seasoned).sorted { $0.turn < $1.turn }.prefix(limit).map(\.id)
  }
}

extension [HighlightedSave] {
  /// The pinned ones, the last pinned first.
  public var pinned: [KeptHighlight] {
    flatMap(\.highlights).filter { $0.pinnedAt != nil }.sorted {
      ($0.pinnedAt ?? 0, $0.id.id) > ($1.pinnedAt ?? 0, $1.id.id)
    }
  }

  /// Their tags, the most used first. One for each, however it's cased.
  public var tags: [Tag] {
    var counts: [String: (name: String, count: Int)] = [:]
    for tag in flatMap(\.highlights).flatMap(\.tags) {
      counts[tag.lowercased(), default: (tag, 0)].count += 1
    }
    return counts.values.map { Tag(name: $0.name, count: $0.count) }.sorted {
      if $0.count != $1.count { return $0.count > $1.count }
      return $0.name.localizedStandardCompare($1.name) == .orderedAscending
    }
  }
}

extension Save {
  fileprivate var keptHighlights: [KeptHighlight] {
    var seen: Set<String> = []
    return highlights.compactMap { KeptHighlight($0, in: rkey) }
      .filter { seen.insert($0.id.id).inserted }
  }
}

extension LibraryModel {
  public func pin(_ highlight: HighlightID, _ isPinned: Bool, now: Date = .now) {
    edit(highlight, "pinnedAt", isPinned ? .number(now.milliseconds) : nil)
  }

  public func tag(_ highlight: HighlightID, _ tag: String, on: Bool) {
    guard let kept = library.highlight(highlight) else { return }
    let tag = tag.trimmed
    var tags = kept.tags.filter { $0.lowercased() != tag.lowercased() }
    if on, !tag.isEmpty {
      if kept.hasTag(tag) { return }
      tags.append(tag)
    }
    edit(highlight, "tags", tags.isEmpty ? nil : .array(tags.map(JSONValue.string)))
  }

  public func setPace(_ pace: ReviewPace, of highlight: HighlightID) {
    edit(highlight, "reviewIntent", pace == .later ? nil : .string(pace.rawValue))
  }

  /// Gives what puts it back. That's private, if it was on Margin: it's gone from there.
  @discardableResult
  public func remove(_ highlight: HighlightID) -> () -> Void {
    guard case .object(var kept) = library.saves[highlight.save]?.highlight(highlight.id) else {
      return {}
    }
    for field in kept.keys where field.hasPrefix("margin") { kept[field] = nil }
    perform(.highlight(save: highlight.save, id: highlight.id, nil, fields: nil))
    return { [weak self] in
      self?.perform(
        .highlight(save: highlight.save, id: highlight.id, .object(kept), fields: nil))
    }
  }
}
