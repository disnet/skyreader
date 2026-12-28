import Foundation

/// The words on a PDF's pages, to find a highlight there that was made in its text. The two
/// differ in spaces, in hyphens at the ends of lines and in ligatures, so only the letters and
/// numbers are compared.
public struct PrintedText: Sendable {
  /// A part of one page's text, as `NSString` counts it.
  public struct Part: Equatable, Sendable {
    public var page: Int
    public var range: NSRange
  }

  private var letters: [Unicode.Scalar] = []
  /// Where each letter is from.
  private var parts: [Part] = []
  /// Where each page's letters are.
  private var pages: [Range<Int>] = []
  /// How many letters a page number, a footer and the like can have.
  private static let margin = 200

  public init(pages: [String]) {
    for (page, text) in pages.enumerated() {
      let start = letters.count
      Self.eachLetter(of: text) { letter, range in
        letters.append(letter)
        parts.append(Part(page: page, range: range))
      }
      self.pages.append(start..<letters.count)
    }
  }

  /// A part for each page it's on. None if it isn't there.
  public func find(_ exact: String, prefix: String? = nil, suffix: String? = nil) -> [Part] {
    let quote = Self.letters(of: exact)
    guard let first = quote.first, quote.count <= letters.count else { return [] }
    let before = Array(Self.letters(of: prefix ?? "").reversed())
    let after = Self.letters(of: suffix ?? "")
    var best: (start: Int, score: Int)?
    for start in 0...(letters.count - quote.count) where letters[start] == first {
      guard letters[start...].starts(with: quote) else { continue }
      // The same words can be there twice: then it's the one with the right ones around it.
      let score =
        zip(letters[..<start].reversed(), before).prefix { $0 == $1 }.count
        + zip(letters[(start + quote.count)...], after).prefix { $0 == $1 }.count
      if score > best?.score ?? -1 { best = (start, score) }
    }
    guard let best else { return acrossPages(quote) }
    return joined(best.start..<(best.start + quote.count))
  }

  /// One that goes on over the page: the text has no page numbers, headers or footers, and the
  /// pages have them in the middle of it.
  private func acrossPages(_ quote: [Unicode.Scalar]) -> [Part] {
    // Fewer letters than this could be anywhere.
    let least = 6
    var best: (first: Range<Int>, second: Range<Int>)?
    for (page, next) in zip(pages, pages.dropFirst()) {
      for start in page where letters[start] == quote[0] {
        let count = zip(letters[start..<page.upperBound], quote).prefix { $0 == $1 }.count
        let rest = quote[count...]
        guard count >= least, rest.count >= least, count > best?.first.count ?? 0,
          page.upperBound - (start + count) <= Self.margin
        else { continue }
        for goesOn in next.prefix(Self.margin + 1)
        where letters[goesOn..<next.upperBound].starts(with: rest) {
          best = (start..<(start + count), goesOn..<(goesOn + rest.count))
          break
        }
      }
    }
    return best.map { joined($0.first) + joined($0.second) } ?? []
  }

  private func joined(_ range: Range<Int>) -> [Part] {
    parts[range].reduce(into: []) { found, part in
      if let last = found.last, last.page == part.page {
        found[found.count - 1].range = NSUnionRange(last.range, part.range)
      } else {
        found.append(part)
      }
    }
  }

  private static func letters(of text: String) -> [Unicode.Scalar] {
    var letters: [Unicode.Scalar] = []
    eachLetter(of: text) { letter, _ in letters.append(letter) }
    return letters
  }

  private static func eachLetter(of text: String, _ body: (Unicode.Scalar, NSRange) -> Void) {
    var place = 0
    for scalar in text.unicodeScalars {
      let range = NSRange(location: place, length: scalar.utf16.count)
      place += range.length
      if scalar.isASCII {
        if scalar.properties.isAlphabetic || scalar.properties.numericType != nil {
          body(scalar, range)
        }
        continue
      }
      // "ﬁ" is an f and an i, and "é" an e, however it's written.
      for part in String(scalar).decomposedStringWithCompatibilityMapping.unicodeScalars
      where part.properties.isAlphabetic || part.properties.numericType != nil {
        body(part, range)
      }
    }
  }
}
