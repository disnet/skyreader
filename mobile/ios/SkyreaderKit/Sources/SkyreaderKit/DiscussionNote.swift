import Foundation

// What someone said of a page, without what the page already says. Much of what links to an
// article is a bot's: its headline, or the site's name, and the address. This is
// frontend/src/lib/utils/discussionNote.ts, which says why for each step; a change to one is a
// change to both.

extension String {
  /// Nil when nothing is left. `titles` are the article's headline and the site's name.
  func withoutLinkAndTitle(_ titles: [String]) -> String? {
    // More than a row shows, and a note can be as long as a book.
    let start = String(prefix(1000))
    // First whether there's anything to it, taking titles out wherever they stand, and then
    // what it is, leaving those that are part of a sentence.
    guard start.cleaned(titles, onlySetApart: false) != nil else { return nil }
    return start.cleaned(titles, onlySetApart: true)
  }

  private func cleaned(_ titles: [String], onlySetApart: Bool) -> String? {
    let gap = onlySetApart ? " \(boundary) " : " "
    var text = replacing(
      /\(?\bhttps?:\/\/[^\s)]+\)?/.ignoresCase().wordBoundaryKind(.simple), with: gap)
    let before = text
    text = before.replacing(
      /\(?\b(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/[^\s)]*)?\)?/
        .ignoresCase().wordBoundaryKind(.simple)
    ) { match in
      let words = before[match.range]
      return before.isHandle(at: match.range.lowerBound) || !words.isLink ? String(words) : gap
    }
    if onlySetApart {
      text = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        .joined(separator: gap)
    }
    for title in titles { text = text.without(title: title, onlySetApart: onlySetApart) }
    let words = text.split { $0.isWhitespace || $0 == boundary }.joined(separator: " ")
      .withoutLooseEnds
    guard !words.allSatisfy({ $0.isWhitespace || punctuation.contains($0) }),
      !linkLabels.contains(words.comparable)
    else { return nil }
    return words
  }

  /// Letters and numbers only: a bot changes the rest freely.
  private var comparable: String {
    lowercased().unicodeScalars.split { !$0.isLetterOrNumber }.map(String.init)
      .joined(separator: " ")
  }

  /// Whether what's there is part of `@someone.example.com`, a name and not a link.
  private func isHandle(at place: Index) -> Bool {
    self[..<place].last { !($0.isASCII && ($0.isLetter || $0.isNumber) || ".-".contains($0)) }
      == "@"
  }

  /// Takes it off either end of the text.
  private func without(title: String, onlySetApart: Bool) -> String {
    let key = title.comparable
    // A short one could be any words.
    guard key.utf16.count >= 8 else { return self }
    if comparable == key { return "" }
    let words = split(whereSeparator: \.isWhitespace).map(String.init)
    // Counted by what's in them: a title's marks may split it into other words.
    func length(_ run: (Int) -> ArraySlice<String>) -> Int? {
      for count in 1..<(words.count + 1) {
        let found = run(count).joined(separator: " ").comparable
        if found == key { return count }
        if found.utf16.count > key.utf16.count { return nil }
      }
      return nil
    }
    if words.isEmpty { return self }
    if let count = length({ words.prefix($0) }) {
      let rest = words.dropFirst(count)
      if !onlySetApart || Self.isSetApart(words.prefix(count), before: rest) {
        return rest.joined(separator: " ")
      }
    }
    if let count = length({ words.suffix($0) }) {
      let rest = words.dropLast(count)
      let last = rest.last?.last
      if !onlySetApart || last.map({ $0 == boundary || closers.contains($0) }) ?? true {
        return rest.joined(separator: " ")
      }
    }
    return self
  }

  private static func isSetApart(
    _ title: ArraySlice<String>, before rest: ArraySlice<String>
  ) -> Bool {
    guard let next = rest.first, let first = next.first else { return true }
    return first == boundary || separators.contains(first) || ".…".contains(first)
      || title.last?.last.map(separators.contains) ?? false
      || linkLabels.contains(next.comparable)
  }

  /// Without marks at either end that had something beside them once.
  private var withoutLooseEnds: String {
    var text = self[...]
    while true {
      let before = text
      text = text.drop { $0.isWhitespace || separators.contains($0) || $0 == "." }
      while let last = text.last, last.isWhitespace || separators.contains(last) {
        text.removeLast()
      }
      if let first = text.first, let other = pairs[first], !text.dropFirst().contains(other) {
        text.removeFirst()
      } else if let last = text.last, let other = pairs[last],
        !text.dropLast().contains(other)
      {
        text.removeLast()
      }
      if text == before { return String(text) }
    }
  }
}

extension Substring {
  /// Not a word with a dot in it, such as "node.js".
  fileprivate var isLink: Bool {
    let bare = drop { $0 == "(" }
    if bare.contains("/") { return true }
    let end = bare.split(separator: ".").last?.filter { $0 != ")" } ?? ""
    return linkEndings.contains(end.lowercased())
  }
}

extension Unicode.Scalar {
  fileprivate var isLetterOrNumber: Bool {
    switch properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
      .decimalNumber, .letterNumber, .otherNumber:
      true
    default: false
    }
  }
}

/// Where a link or the end of a line was.
private let boundary: Character = "\u{E000}"
private let separators: Set<Character> = ["-", "–", "—", "·", "•", "|", ",", ":", ";"]
private let closers = separators.union(".!?…'\"“”‘’)]}")
private let punctuation = closers.union("([{")
private let pairs: [Character: Character] = [
  "“": "”", "”": "“", "‘": "’", "’": "‘", "\"": "\"", "'": "'", "(": ")", ")": "(", "[": "]",
  "]": "[",
]
private let linkLabels: Set = [
  "discussion", "discussions", "comments", "comment", "link", "links", "article", "read more",
  "read", "via", "source", "submitted", "thread", "hn", "story", "post", "new", "more",
]
private let linkEndings: Set = [
  "com", "org", "net", "io", "dev", "xyz", "app", "so", "ai", "co", "me", "info", "news", "blog",
  "pub", "social", "site", "link", "page", "press", "media", "sh", "gg", "fm", "tv", "to", "cc",
  "uk", "de", "fr", "jp", "ca", "au", "nl", "se", "no", "it", "es", "ru", "in", "cn", "br", "pl",
  "at",
]
