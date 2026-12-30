import Foundation

public struct Tag: Hashable, Identifiable, Sendable {
  public let name: String
  /// How many saves have it.
  public let count: Int
  public var id: String { name }

  public init(name: String, count: Int) {
    self.name = name
    self.count = count
  }
}

/// The lists the app shows, by the web app's rules (`frontend/src/lib/utils/savedPile.ts`
/// and `shelf.ts`).
extension Library {
  /// Still to read, newest first.
  public var inbox: [Save] { newestFirst { !$0.isArchived } }

  /// Everything. What was read last comes first, then the newest.
  public var shelf: [Save] { newestFirst { _ in true }.latestFirst(\.lastReadAt) }

  /// What the reader put on the Shelf by hand while it held only that, and filed nowhere since.
  /// Books and PDFs were always there.
  public var kept: [Save] {
    newestFirst {
      $0.shelved && $0.kind == .article && $0.collections.isEmpty && !unfiled.contains($0.rkey)
    }
  }

  /// The pinned ones first, as on the web, and each lot in the reader's order.
  public var shelfCollections: [ShelfCollection] {
    let ordered = orderedCollections
    return ordered.filter(\.pinned) + ordered.filter { !$0.pinned }
  }

  /// Those with each of the words in their name. All of them, for no words.
  public func shelfCollections(matching text: String) -> [ShelfCollection] {
    let words = text.split(whereSeparator: \.isWhitespace).map { String($0).foldedForSearch }
    return shelfCollections.filter { collection in
      let name = collection.name.foldedForSearch
      return words.allSatisfy(name.contains)
    }
  }

  /// Every tag the reader has given a save, by name. Only those with each of these words, if
  /// there are any.
  public func tags(matching text: String = "") -> [Tag] {
    let words = text.split(whereSeparator: \.isWhitespace).map { String($0).foldedForSearch }
    return Array(saves.values).tagsUsed.filter { tag in
      let name = tag.name.foldedForSearch
      return words.allSatisfy(name.contains)
    }
  }

  /// A collection keeps the order the reader gave it.
  public func saves(in collection: ShelfCollection) -> [Save] {
    collection.saves.compactMap { saves[$0] }
  }

  /// Everything saved with each of the words in its title, author, site or description,
  /// however they're cased or accented.
  public func search(_ text: String) -> [Save] {
    let words = text.split(whereSeparator: \.isWhitespace).map { String($0).foldedForSearch }
    guard !words.isEmpty else { return [] }
    return newestFirst { save in
      let details = [save.displayTitle, save.author, save.domain, save.plainDescription]
        .compactMap { $0 }.joined(separator: "\n").foldedForSearch
      return words.allSatisfy(details.contains)
    }
  }

  private func newestFirst(_ isIncluded: (Save) -> Bool) -> [Save] {
    // `savedAt` is ISO 8601 in UTC, always as long, so it sorts as text.
    saves.values.filter(isIncluded).sorted { ($0.savedAt, $0.rkey) > ($1.savedAt, $1.rkey) }
  }
}

/// All of the Shelf, or what's in the Queue, or what the reader is done with.
public enum ShelfPart: String, CaseIterable, Sendable { case all, toRead, done }

extension [Save] {
  /// The last one done comes first in what's done: finishing it counts as reading it. The rest
  /// stay as they are.
  public func only(_ part: ShelfPart) -> [Save] {
    switch part {
    case .all: self
    case .toRead: filter { !$0.isArchived }
    case .done:
      filter(\.isArchived).latestFirst { Swift.max($0.lastReadAt, $0.archivedAt ?? 0) }
    }
  }

  fileprivate func latestFirst(_ time: (Save) -> Milliseconds) -> [Save] {
    enumerated().sorted { a, b in
      (time(b.element), a.offset) < (time(a.element), b.offset)
    }.map(\.element)
  }

  /// The tags these have, by name.
  public var tagsUsed: [Tag] {
    var counts: [String: Int] = [:]
    for save in self { for tag in save.tags { counts[tag, default: 0] += 1 } }
    return counts.map { Tag(name: $0.key, count: $0.value) }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Those with any of these tags, as on the web. All of them, for none.
  public func tagged(_ tags: Set<String>) -> [Save] {
    tags.isEmpty ? self : filter { !tags.isDisjoint(with: $0.tags) }
  }

  /// A save that has only the tags and collections all of these do, for the lists of those to
  /// show them as one.
  public var asOne: Save? {
    guard var one = first else { return nil }
    for save in dropFirst() {
      one.tags.removeAll { !save.tags.contains($0) }
      one.collections.removeAll { !save.collections.contains($0) }
    }
    return one
  }

  /// The first from each site, up to so many sites.
  public func firstOfEachSite(_ limit: Int) -> [Save] {
    var sites: Set<String> = []
    var first: [Save] = []
    for save in self where first.count < limit {
      if sites.insert(save.domain ?? save.rkey).inserted { first.append(save) }
    }
    return first
  }
}

extension Save {
  public enum Kind: Sendable { case article, pdf, book }

  public var kind: Kind {
    switch contentType {
    // 'book' is one imported from Kindle or Readwise as its highlights.
    case "epub", "book": .book
    case "pdf": .pdf
    default: .article
    }
  }

  public var displayTitle: String {
    if let title, !title.isEmpty { title.decodingEntities } else { url }
  }

  /// A book or PDF is credited to its author, an article to its site.
  public var byline: String? {
    let names = kind == .article ? [domain, author] : [author]
    return names.compactMap { $0 }.first { !$0.isEmpty }
  }

  /// Without the markup a feed may have left in it.
  var plainDescription: String? {
    guard var text = description else { return nil }
    if text.contains("<") { text = text.replacing(/<\/?[a-zA-Z][^>]*>/, with: " ") }
    let words = text.decodingEntities.split(whereSeparator: \.isWhitespace)
    return words.isEmpty ? nil : words.joined(separator: " ")
  }

  /// At 200 words a minute.
  public var minutes: Int? {
    guard let wordCount, wordCount > 0 else { return nil }
    return max(1, Int((Double(wordCount) / 200).rounded()))
  }

  /// How far through, 0 to 1, once it's begun: in a PDF's text or its pages, whichever was read last.
  public var fractionRead: Double? {
    if let fraction = printedPlace?.fraction,
      pdfPlace?["lastReadAt"]?.number ?? 0 >= progress?.lastReadAt ?? 0
    {
      return fraction
    }
    guard let progress, progress.totalParagraphs > 0, progress.paragraphIndex >= 0 else {
      return nil
    }
    return min(1, Double(progress.paragraphIndex + 1) / Double(progress.totalParagraphs))
  }

  /// What's still to read of it.
  public var minutesLeft: Int? { minutesLeft(from: fractionRead ?? 0) }

  /// From so far through, 0 to 1.
  public func minutesLeft(from fraction: Double) -> Int? {
    minutes.map { max(1, Int((Double($0) * (1 - fraction)).rounded())) }
  }

  /// Such as "10m", "1h 30m" or "2h".
  public static func duration(minutes: Int) -> String {
    let (hours, rest) = minutes.quotientAndRemainder(dividingBy: 60)
    if hours == 0 { return "\(rest)m" }
    return rest == 0 ? "\(hours)h" : "\(hours)h \(rest)m"
  }

  var lastReadAt: Milliseconds {
    max(progress?.lastReadAt ?? 0, pdfPlace?["lastReadAt"]?.number ?? 0)
  }
}

extension String {
  /// What has to be found, for all that was typed to be.
  var searchWords: [String] {
    split(whereSeparator: \.isWhitespace).map { String($0).foldedForSearch }
  }

  var foldedForSearch: String {
    let folded = folding(
      options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
    // The keyboard types curly quotes, and titles have either.
    guard folded.unicodeScalars.contains(where: { "’‘“”".unicodeScalars.contains($0) }) else {
      return folded
    }
    return String(
      folded.map { "’‘".contains($0) ? "'" : "“”".contains($0) ? "\"" : $0 })
  }

  private static let entities = [
    "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ", "hellip": "…",
    "mdash": "—", "ndash": "–", "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”",
    "laquo": "«", "raquo": "»", "copy": "©", "reg": "®", "trade": "™", "deg": "°",
    "middot": "·", "bull": "•", "szlig": "ß", "shy": "", "zwnj": "", "zwj": "", "ensp": " ",
    "emsp": " ", "thinsp": " ",
  ]

  /// What follows the letter in the name of an accented one, such as "eacute".
  private static let accents = [
    "acute": "\u{301}", "grave": "\u{300}", "circ": "\u{302}", "tilde": "\u{303}",
    "uml": "\u{308}", "ring": "\u{30A}", "cedil": "\u{327}",
  ]

  /// Feeds sometimes send titles with entities in them (the web's `utils/entities.ts`).
  var decodingEntities: String {
    // By hand: a search decodes the whole library, and a regex takes seconds over that.
    var decoded = ""
    var rest = self[...]
    while let start = rest.firstIndex(of: "&") {
      decoded += rest[..<start]
      rest = rest[start...].dropFirst()
      if let end = rest.prefix(12).firstIndex(of: ";"), let entity = Self.entity(rest[..<end]) {
        decoded += entity
        rest = rest[end...].dropFirst()
      } else {
        decoded += "&"
      }
    }
    return decoded + rest
  }

  /// Nil if it isn't one.
  private static func entity(_ name: Substring) -> String? {
    guard name.first == "#" else {
      if let accent = accents[String(name.dropFirst())] {
        return (String(name.prefix(1)) + accent).precomposedStringWithCanonicalMapping
      }
      return entities[name.lowercased()]
    }
    let isHex = name.dropFirst().first?.lowercased() == "x"
    let digits = name.dropFirst(isHex ? 2 : 1)
    guard digits.first?.isHexDigit == true, let code = UInt32(digits, radix: isHex ? 16 : 10),
      code > 0
    else { return nil }
    return Unicode.Scalar(code).map { String(Character($0)) }
  }
}
