import Foundation

/// What's typed into search, by the web app's rules (`backend/src/services/search-query.ts`):
/// every word has to be there, "a phrase" as it is, and a -word mustn't be.
struct SearchQuery: Sendable {
  /// As `SearchText.folded` has them. Each may be how a longer word begins.
  let wanted: [String]
  /// Whole words only: "-art" mustn't take away an article.
  let unwanted: [String]

  private static let most = 16

  /// Nil if there's nothing to look for.
  init?(_ text: String) {
    var wanted: [String] = []
    var unwanted: [String] = []
    for match in Self.straightQuotes(text).matches(of: /(-?)(?:"([^"]*)"?|(\S+))/) {
      guard wanted.count + unwanted.count < Self.most else { break }
      let words = SearchText(String(match.2 ?? match.3 ?? "")).folded
        .split(separator: " ").joined(separator: " ")
      if words.isEmpty { continue }
      if match.1.isEmpty { wanted.append(words) } else { unwanted.append(words) }
    }
    if wanted.isEmpty { return nil }
    self.wanted = wanted
    self.unwanted = unwanted
  }

  /// Where each wanted word can begin in a text: a word, or anywhere in writing without spaces.
  var starts: [String] { wanted.map { Self.isSpaced($0) ? " " + $0 : $0 } }
  var wholes: [String] { unwanted.map { Self.isSpaced($0) ? " " + $0 + " " : $0 } }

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

  private static func isSpaced(_ word: String) -> Bool {
    switch word.unicodeScalars.first?.value ?? 0 {
    // Thai, Lao, Burmese, Khmer, Japanese and Chinese.
    case 0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x3040...0x30FF, 0x3400...0x9FFF,
      0xF900...0xFAFF, 0x20000...0x3FFFF:
      false
    default: true
    }
  }
}

/// A text to be searched. Both have a space at each end, and as many scalars, so a place in
/// one is the same place in the other.
struct SearchText: Sendable {
  let plain: String
  /// Without case, accents or punctuation.
  let folded: String

  init(_ text: String) {
    let words = text.replacing("\u{AD}", with: "").split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
    self.init(padded: " " + words.precomposedStringWithCanonicalMapping + " ")
  }

  init(html: String) { self.init(html.textOfHTML) }

  /// A part of another's `plain`.
  init(padded: String) {
    plain = padded
    var folded = String.UnicodeScalarView()
    var known: [Unicode.Scalar: Unicode.Scalar] = [:]
    for scalar in padded.unicodeScalars {
      switch scalar.value {
      case 0x30...0x39, 0x61...0x7A: folded.append(scalar)
      case 0x41...0x5A: folded.append(Unicode.Scalar(UInt8(scalar.value) + 32))
      case ..<0x80: folded.append(" ")
      default:
        let simple = known[scalar] ?? Self.fold(scalar)
        known[scalar] = simple
        folded.append(simple)
      }
    }
    self.folded = String(folded)
  }

  private static func fold(_ scalar: Unicode.Scalar) -> Unicode.Scalar {
    let simple = String(scalar).folding(
      options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil
    ).unicodeScalars
    let folded = simple.count == 1 ? simple.first! : scalar
    return switch folded.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
      .decimalNumber, .letterNumber, .otherNumber, .nonspacingMark, .spacingMark:
      folded
    default: " "
    }
  }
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
  static let length = 200
  static let before = 50

  /// Around the one of the words that comes first last: likely the one that's rarest.
  init?(_ text: SearchText, _ query: SearchQuery, source: Source) {
    let places = query.starts.compactMap { text.folded.range(of: $0, options: .literal) }
    guard let place = places.map(\.lowerBound).max() else { return nil }
    let at = text.folded.unicodeScalars.distance(from: text.folded.startIndex, to: place)
    let scalars = text.plain.unicodeScalars
    let from = max(0, at - Self.before)
    self.init(
      part: String(String.UnicodeScalarView(scalars.dropFirst(from).prefix(Self.length))),
      isStart: from == 0, isEnd: from + Self.length >= scalars.count, query, source: source)
  }

  /// `part` of a text's `plain`.
  init(part: String, isStart: Bool, isEnd: Bool, _ query: SearchQuery, source: Source) {
    let folded = Array(SearchText(padded: part).folded.unicodeScalars)
    let plain = Array(part.unicodeScalars)
    var isMatch = Array(repeating: false, count: plain.count)
    for start in query.starts.map({ Array($0.unicodeScalars) }) where start.count <= folded.count {
      for index in 0...(folded.count - start.count)
      where folded[index] == start[0] && folded[index..<(index + start.count)] == start[...] {
        // Not the space before it.
        for place in (start[0] == " " ? 1 : 0)..<start.count { isMatch[index + place] = true }
      }
    }
    // Only whole words, unless that's most of it.
    var from = isStart ? 1 : 0
    var to = isEnd ? plain.count - 1 : plain.count
    if !isStart, let space = plain.prefix(Self.before / 2).firstIndex(of: " ") { from = space + 1 }
    if !isEnd, let space = plain.suffix(Self.before / 2).lastIndex(of: " ") { to = space }
    var runs: [Run] = []
    for index in from..<max(from, to) {
      if runs.last?.match != isMatch[index] { runs.append(Run(text: "", match: isMatch[index])) }
      runs[runs.count - 1].text.unicodeScalars.append(plain[index])
    }
    if !isStart { runs.insert(Run(text: "…", match: false), at: 0) }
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

/// What was found in a save's text.
struct TextFind: Sendable {
  /// Which of the wanted words are in it.
  var has: [Bool]
  /// It has an unwanted one.
  var isUnwanted = false
  var passage: SearchPassage?
}

extension Library {
  /// The saves with every wanted word in their details, highlights, notes or text, and none
  /// that's unwanted. First those found by their details, then by what the reader marked or
  /// wrote, then the rest; each lot newest first.
  func hits(_ query: SearchQuery, inTexts texts: [String: TextFind]) -> [SearchHit] {
    let (starts, wholes) = (query.starts, query.wholes)
    var found: [(order: Int, save: Save, passage: SearchPassage?)] = []
    for save in saves.values {
      let shown = SearchText(
        [save.displayTitle, save.author, save.domain].compactMap { $0 }.joined(separator: "\n"))
      let about = SearchText(save.plainDescription ?? "")
      let marks: [(text: SearchText, source: SearchPassage.Source)] = save.highlights.flatMap {
        [($0["selector"]?["exact"]?.string, .highlight), ($0["note"]?.string, .note)]
          .compactMap { text, source in text.map { (SearchText($0), source) } }
      }
      let text = texts[save.rkey]
      if text?.isUnwanted == true { continue }
      let all = [shown, about] + marks.map(\.text)
      if wholes.contains(where: { whole in all.contains { $0.has(whole) } }) { continue }

      // A title is short enough to look inside its words too.
      let inShown = query.wanted.map(shown.has)
      if !inShown.contains(false) {
        found.append((0, save, nil))
        continue
      }
      let inAbout = zip(query.wanted, starts).map { about.has($0) || about.has($1) }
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
    return found.sorted {
      ($1.order, $0.save.savedAt, $0.save.rkey) > ($0.order, $1.save.savedAt, $1.save.rkey)
    }.map { SearchHit(rkey: $0.save.rkey, passage: $0.passage) }
  }
}

extension SearchText {
  func has(_ words: String) -> Bool { folded.range(of: words, options: .literal) != nil }
}

extension String {
  /// Those that don't end a word.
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
        index += 4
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
