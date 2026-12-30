import Foundation

/// What's typed into search, by the web app's rules (`backend/src/services/search-query.ts`):
/// every word has to be there, "a phrase" as it is, and a -word mustn't be.
struct SearchQuery: Sendable {
  struct Words: Equatable, Sendable {
    /// As typed, for titles: "C++" is more than a "c", and an emoji is no word at all.
    let typed: String
    /// As `SearchText.folded` has them. Empty for a search of nothing but signs.
    let folded: String

    /// How they'd begin in a text: where a word does, or anywhere in writing without spaces.
    /// One letter has to be the whole word.
    var start: String {
      guard let first = folded.unicodeScalars.first else { return "\u{1}" }  // Never in a text.
      if first.isUnspaced { return folded }
      return " " + folded + (folded.unicodeScalars.count == 1 ? " " : "")
    }

    /// Them and no longer word: "-art" mustn't take away an article.
    var whole: String {
      folded.unicodeScalars.first?.isUnspaced == true ? folded : " " + folded + " "
    }
  }

  let wanted: [Words]
  let unwanted: [Words]

  private static let most = 16

  /// Nil if there's nothing to look for.
  init?(_ text: String) {
    var wanted: [Words] = []
    var unwanted: [Words] = []
    for match in Self.straightQuotes(text).matches(of: /(-?)(?:"([^"]*)"?|(\S+))/) {
      guard wanted.count + unwanted.count < Self.most else { break }
      let typed = String(match.2 ?? match.3 ?? "").trimmed
      if typed.isEmpty { continue }
      let words = Words(typed: typed.foldedForSearch, folded: SearchText(typed).folded.trimmed)
      if match.1.isEmpty {
        wanted.append(words)
      } else if !words.folded.isEmpty {
        unwanted.append(words)
      }
    }
    // The "&" of "salt & light" says nothing beside words, but may be all there is.
    if wanted.contains(where: { !$0.folded.isEmpty }) { wanted.removeAll { $0.folded.isEmpty } }
    if wanted.isEmpty { return nil }
    self.wanted = wanted
    self.unwanted = unwanted
  }

  /// What to ask the server, for which only `word*` is how a word begins: the last may still be
  /// being typed.
  static func forServer(_ text: String) -> String {
    let text = straightQuotes(text).trimmed
    let last = text.split(whereSeparator: \.isWhitespace).last ?? ""
    let isWord = last.count > 1 && !last.hasPrefix("-") && last.allSatisfy { $0.isLetter }
    return isWord && text.count { $0 == "\"" }.isMultiple(of: 2) ? text + "*" : text
  }

  /// The keyboard types curly ones.
  private static func straightQuotes(_ text: String) -> String {
    text.replacing(/[“”„]/, with: "\"")
  }
}

extension Unicode.Scalar {
  /// Of Thai, Lao, Burmese, Khmer, Japanese or Chinese, which put no spaces between words.
  fileprivate var isUnspaced: Bool {
    switch value {
    case 0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x3040...0x30FF, 0x3400...0x9FFF,
      0xF900...0xFAFF, 0x20000...0x3FFFF:
      true
    default: false
    }
  }
}

/// A text to be searched.
struct SearchText: Sendable {
  /// Its words, a space between each.
  let plain: String
  /// Without case, accents or signs, and a space around each word. Also between writing with
  /// spaces and without: "新しいiPhone" has an "iphone" in it.
  let folded: String
  /// Where in `plain` each scalar of `folded` comes from.
  let places: [Int]

  init(_ text: String) {
    let words = text.replacing("\u{AD}", with: "").split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
    self.init(plain: words.precomposedStringWithCanonicalMapping)
  }

  init(html: String) { self.init(html.textOfHTML) }

  /// `plain`, or a part of another's.
  init(plain: String) {
    self.plain = plain
    var folded = String.UnicodeScalarView(" ".unicodeScalars)
    var places = [0]
    var last: Unicode.Scalar = " "
    var known: [Unicode.Scalar: [Unicode.Scalar]] = [:]
    func add(_ scalar: Unicode.Scalar, _ place: Int) {
      if scalar == " ", last == " " { return }
      if scalar != " ", last != " ", scalar.isUnspaced != last.isUnspaced {
        folded.append(" ")
        places.append(place)
      }
      folded.append(scalar)
      places.append(place)
      last = scalar
    }
    var place = 0
    for scalar in plain.unicodeScalars {
      switch scalar.value {
      case 0x30...0x39, 0x61...0x7A: add(scalar, place)
      case 0x41...0x5A: add(Unicode.Scalar(UInt8(scalar.value) + 32), place)
      case ..<0x80: add(" ", place)
      default:
        let simple = known[scalar] ?? Self.fold(scalar)
        known[scalar] = simple
        for scalar in simple { add(scalar, place) }
      }
      place += 1
    }
    add(" ", place)
    self.folded = String(folded)
    self.places = places
  }

  /// To none for an accent by itself, and to two for "ß".
  private static func fold(_ scalar: Unicode.Scalar) -> [Unicode.Scalar] {
    if (0x300...0x36F).contains(scalar.value) { return [] }
    return String(scalar).foldedForSearch.unicodeScalars.map { folded in
      switch folded.properties.generalCategory {
      case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
        .decimalNumber, .letterNumber, .otherNumber, .nonspacingMark, .spacingMark:
        folded
      default: " "
      }
    }
  }

  func has(_ words: String) -> Bool { folded.range(of: words, options: .literal) != nil }
}

/// Where in a save the words were found, a line or two of it.
public struct SearchPassage: Equatable, Sendable {
  public enum Source: Sendable { case text, highlight, note }

  public struct Run: Decodable, Equatable, Sendable {
    public var text: String
    /// It's one of the words looked for.
    public var match: Bool
  }

  public let source: Source
  public let runs: [Run]

  init(source: Source, runs: [Run]) {
    self.source = source
    self.runs = runs
  }

  /// How much is shown, and of that, how much before the words. In scalars.
  private static let length = 200
  private static let before = 50

  /// Around the one of the words that comes first last: likely the one that's rarest. Nil if
  /// there are none. The text may be `cut` from a longer one, at its start or end.
  init?(
    _ text: SearchText, _ query: SearchQuery, source: Source, cut: (start: Bool, end: Bool) = (false, false)
  ) {
    let folded = Array(text.folded.unicodeScalars)
    var isMatch: Set<Int> = []
    var firsts: [Int] = []
    for start in query.wanted.map({ Array($0.start.unicodeScalars) })
    where start.count <= folded.count {
      var isFound = false
      for index in 0...(folded.count - start.count)
      where folded[index] == start[0] && folded[index..<(index + start.count)] == start[...] {
        // Not the spaces around it.
        let word = (index..<(index + start.count)).filter { folded[$0] != " " }
        if !isFound, let first = word.first { firsts.append(text.places[first]) }
        isFound = true
        for place in word { isMatch.insert(text.places[place]) }
      }
    }
    guard let around = firsts.max() else { return nil }
    let plain = Array(text.plain.unicodeScalars)
    var from = max(0, around - Self.before)
    var to = min(plain.count, from + Self.length)
    let (isStart, isEnd) = (from == 0 && !cut.start, to == plain.count && !cut.end)
    // Only whole words, where there are spaces to go by.
    if !isStart, let space = plain[from...].prefix(Self.before / 2).firstIndex(of: " ") {
      from = space + 1
    }
    if !isEnd, let space = plain[..<to].suffix(Self.before / 2).lastIndex(of: " "), space > from {
      to = space
    }
    var runs: [Run] = isStart ? [] : [Run(text: "…", match: false)]
    for index in from..<to {
      let match = isMatch.contains(index)
      if runs.last?.match != match { runs.append(Run(text: "", match: match)) }
      runs[runs.count - 1].text.unicodeScalars.append(plain[index])
    }
    if !isEnd { runs.append(Run(text: "…", match: false)) }
    self.init(source: source, runs: runs)
  }
}

public struct SearchHit: Equatable, Identifiable, Sendable {
  public let rkey: String
  /// Nil if its title and source say it all.
  public let passage: SearchPassage?
  public var id: String { rkey }
}

/// What the phone finds.
public struct LocalFinds: Equatable, Sendable {
  public var hits: [SearchHit] = []
  /// Saves with an unwanted word, whatever the server says of them.
  public var unwanted: Set<String> = []
  public init() {}
}

/// What was found in a save's text.
struct TextFind: Sendable {
  /// Which of the wanted words are in it.
  var has: [Bool]
  /// It has an unwanted one.
  var isUnwanted: Bool
  var passage: SearchPassage?
}

/// Searches the phone one at a time, and none that's no longer wanted.
actor PhoneSearch {
  /// What a save says besides its text.
  private struct Known {
    let save: Save
    let title: String
    let shown: SearchText
    let about: SearchText
    let marks: [(text: SearchText, source: SearchPassage.Source)]

    init(_ save: Save) {
      self.save = save
      let details = [save.displayTitle, save.author, save.domain].compactMap { $0 }
        .joined(separator: "\n")
      title = details.foldedForSearch
      shown = SearchText(details)
      about = SearchText(save.plainDescription ?? "")
      marks = save.highlights.flatMap { highlight in
        let words = highlight["selector"]?["exact"]?.string
        // After its words, so that those show without them unless a tag was looked for.
        var tagged: String?
        if case .array(let tags) = highlight["tags"], !tags.isEmpty {
          tagged = ([words ?? ""] + tags.compactMap(\.string).map { "#" + $0 })
            .joined(separator: " ")
        }
        let all: [(String?, SearchPassage.Source)] = [
          (words, .highlight), (highlight["note"]?.string, .note), (tagged, .highlight),
        ]
        return all.compactMap { text, source in text.map { (SearchText($0), source) } }
      }
    }
  }

  /// Kept, or each letter typed would fold the whole library again.
  private var known: [String: Known] = [:]

  /// The saves with every wanted word in their details, highlights, notes or text, and none
  /// that's unwanted. First those found by their details, then by what the reader marked or
  /// wrote, then the rest; each lot newest first.
  func find(_ query: SearchQuery, in library: Library, store: LibraryStore) throws -> LocalFinds {
    try Task.checkCancellation()
    let texts = try store.find(query)
    known = known.filter { library.saves[$0.key] != nil }
    let starts = query.wanted.map(\.start)
    var finds = LocalFinds()
    var found: [(order: Int, save: Save, passage: SearchPassage?)] = []
    for (rkey, save) in library.saves {
      try Task.checkCancellation()
      let words = known[rkey].flatMap { $0.save == save ? $0 : nil } ?? Known(save)
      known[rkey] = words
      let (about, marks, text) = (words.about, words.marks, texts[rkey])
      let all = [words.shown, about] + marks.map(\.text)
      if text?.isUnwanted == true
        || query.unwanted.contains(where: { word in all.contains { $0.has(word.whole) } })
      {
        finds.unwanted.insert(rkey)
        continue
      }
      // A title is short enough to look inside its words too.
      let inShown = query.wanted.map {
        words.title.contains($0.typed) || words.shown.has($0.start)
      }
      if !inShown.contains(false) {
        found.append((0, save, nil))
        continue
      }
      let inAbout = starts.map(about.has)
      let inMarks = marks.map { mark in starts.map(mark.text.has) }
      let isWhole = starts.indices.allSatisfy { word in
        inShown[word] || inAbout[word] || text?.has[word] == true
          || inMarks.contains { $0[word] }
      }
      guard isWhole else { continue }
      func count(_ has: [Bool]) -> Int { has.count { $0 } }
      let best = marks.indices.max { count(inMarks[$0]) < count(inMarks[$1]) }
      let inText = text.map { count($0.has) } ?? 0
      if let best, count(inMarks[best]) > 0, count(inMarks[best]) >= inText {
        found.append(
          (1, save, SearchPassage(marks[best].text, query, source: marks[best].source)))
      } else if count(inAbout) > inText {
        found.append((2, save, SearchPassage(about, query, source: .text)))
      } else {
        found.append((2, save, text?.passage))
      }
    }
    finds.hits = found.sorted {
      ($1.order, $0.save.savedAt, $0.save.rkey) > ($0.order, $1.save.savedAt, $1.save.rkey)
    }.map { SearchHit(rkey: $0.save.rkey, passage: $0.passage) }
    return finds
  }
}

extension String {
  /// Tags that don't end a word.
  private static let inline: Set<String> = [
    "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "del", "dfn", "em", "font", "i",
    "ins", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u",
    "var", "wbr",
  ]

  /// Its words, without the markup. By hand and by byte: a book is a megabyte of it.
  var textOfHTML: String {
    let html = Array(utf8)
    var text: [UInt8] = []
    text.reserveCapacity(html.count)
    var index = 0

    func isAt(_ start: Int, _ word: String) -> Bool {
      start + word.utf8.count <= html.count
        && zip(html[start...], word.utf8).allSatisfy { $0 == $1 || $0 | 0x20 == $1 }
    }

    while index < html.count {
      let next = index + 1 < html.count ? html[index + 1] : 0
      guard html[index] == UInt8(ascii: "<"),
        next.isLetter || [UInt8(ascii: "/"), UInt8(ascii: "!"), UInt8(ascii: "?")].contains(next)
      else {
        text.append(html[index])
        index += 1
        continue
      }
      if isAt(index, "<!--") {
        index += 2
        while index < html.count, !isAt(index, "-->") { index += 1 }
        index += 3
        continue
      }
      let nameStart = index + (next == UInt8(ascii: "/") ? 2 : 1)
      let name = String(
        decoding: html[min(nameStart, html.count)...].prefix { $0.isLetter || $0.isDigit },
        as: UTF8.self
      ).lowercased()
      // To the end of the tag, past any ">" in an attribute.
      var quote: UInt8?
      while index < html.count {
        let byte = html[index]
        if let open = quote {
          if byte == open { quote = nil }
        } else if byte == UInt8(ascii: ">") {
          break
        } else if [UInt8(ascii: "\""), UInt8(ascii: "'")].contains(byte),
          html[index - 1] == UInt8(ascii: "=")
        {
          quote = byte
        }
        index += 1
      }
      index += 1
      if ["script", "style"].contains(name), next != UInt8(ascii: "/") {
        while index < html.count, !isAt(index, "</" + name) { index += 1 }
      }
      if !Self.inline.contains(name) { text.append(UInt8(ascii: " ")) }
    }
    return String(decoding: text, as: UTF8.self).decodingEntities
  }
}

extension UInt8 {
  fileprivate var isLetter: Bool { (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(self | 0x20) }
  fileprivate var isDigit: Bool { (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(self) }
}
