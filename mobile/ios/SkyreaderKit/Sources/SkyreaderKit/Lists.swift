import Foundation

/// The lists the app shows, by the web app's rules (`frontend/src/lib/utils/savedPile.ts`
/// and `shelf.ts`).
extension Library {
  /// Still to read, newest first.
  public var inbox: [Save] { newestFirst { !$0.isArchived } }

  public var archive: [Save] { newestFirst { $0.isArchived } }

  /// What was read last comes first, then the newest.
  public var shelf: [Save] {
    let onShelf = newestFirst { $0.shelved }
    return onShelf.enumerated().sorted { a, b in
      (b.element.lastReadAt, a.offset) < (a.element.lastReadAt, b.offset)
    }.map(\.element)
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

  /// What it says of itself, unless that's only its title again.
  public var excerpt: String? {
    guard let text = plainDescription else { return nil }
    func letters(_ text: String) -> String { text.lowercased().filter(\.isAlphanumeric) }
    return letters(text) == letters(displayTitle) ? nil : text
  }

  /// At 200 words a minute.
  public var minutes: Int? {
    guard let wordCount, wordCount > 0 else { return nil }
    return max(1, Int((Double(wordCount) / 200).rounded()))
  }

  /// How far through, 0 to 1, once it's begun.
  public var fractionRead: Double? {
    guard let progress, progress.totalParagraphs > 0, progress.paragraphIndex >= 0 else {
      return nil
    }
    return min(1, Double(progress.paragraphIndex + 1) / Double(progress.totalParagraphs))
  }

  /// What's still to read of it.
  public var minutesLeft: Int? {
    minutes.map { max(1, Int((Double($0) * (1 - (fractionRead ?? 0))).rounded())) }
  }

  var lastReadAt: Milliseconds {
    max(progress?.lastReadAt ?? 0, pdfPlace?["lastReadAt"]?.number ?? 0)
  }
}

extension Character {
  fileprivate var isAlphanumeric: Bool { isLetter || isNumber }
}

extension String {
  fileprivate var foldedForSearch: String {
    // The keyboard types curly quotes, and titles have either.
    folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
      .replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "‘", with: "'")
      .replacingOccurrences(of: "“", with: "\"").replacingOccurrences(of: "”", with: "\"")
  }

  private static let entities = [
    "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ", "hellip": "…",
    "mdash": "—", "ndash": "–", "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”",
    "laquo": "«", "raquo": "»", "copy": "©", "reg": "®", "trade": "™", "deg": "°",
    "middot": "·", "bull": "•",
  ]

  /// Feeds sometimes send titles with entities in them (the web's `utils/entities.ts`).
  var decodingEntities: String {
    guard contains("&") else { return self }
    return replacing(
      /&(?:#(?<decimal>[0-9]+)|#[xX](?<hex>[0-9a-fA-F]+)|(?<name>[a-zA-Z][a-zA-Z0-9]*));/
    ) {
      match in
      if let name = match.name { return Self.entities[name.lowercased()] ?? String(match.0) }
      let code = match.decimal.flatMap { UInt32($0) } ?? match.hex.flatMap { UInt32($0, radix: 16) }
      guard let code, code > 0, let scalar = Unicode.Scalar(code) else { return String(match.0) }
      return String(Character(scalar))
    }
  }
}
