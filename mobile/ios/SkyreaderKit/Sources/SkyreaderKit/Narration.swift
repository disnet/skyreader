import Foundation

/// A text as it's read aloud. A position in it is a number of characters (UTF-16, as the reader
/// page counts them) from its start, through only what's said.
public struct Narration: Sendable {
  /// A block of the text, and where in it that begins.
  public struct Passage: Codable, Sendable {
    public var paragraph: Int
    public var offset: Int
    public var text: String

    public init(paragraph: Int, offset: Int, text: String) {
      self.paragraph = paragraph
      self.offset = offset
      self.text = text
    }
  }

  /// A few sentences, said in one go.
  public struct Piece: Equatable, Sendable {
    public var start: Int
    public var text: String
    public var end: Int { start + text.utf16.count }
  }

  /// Long enough to be said well, and short enough to know about where in it the voice is.
  static let pieceLength = 400

  public let length: Int
  private let passages: [Passage]
  /// Where each passage starts.
  private let starts: [Int]
  private let total: Int

  public init(_ passages: [Passage], total: Int) {
    self.passages = passages
    self.total = total
    var starts: [Int] = []
    var length = 0
    for passage in passages {
      starts.append(length)
      length += passage.text.utf16.count
    }
    self.starts = starts
    self.length = length
  }

  /// Some of it, to tell its language by.
  public var sample: String {
    var sample = ""
    for passage in passages where sample.utf16.count < 2000 { sample += passage.text + "\n" }
    return sample
  }

  // MARK: Places

  public func position(of place: Place) -> Int {
    let next =
      passages.firstIndex { ($0.paragraph, $0.offset) > (place.paragraph, place.offset) }
      ?? passages.count
    guard next > 0 else { return 0 }
    let passage = passages[next - 1]
    // Past its end is something that isn't said, before the next.
    let isWithin = passage.paragraph == place.paragraph
    let along = isWithin ? place.offset - passage.offset : .max
    return starts[next - 1] + min(along, passage.text.utf16.count)
  }

  public func place(at position: Int) -> Place {
    guard let index = passage(at: position) ?? passages.indices.last else {
      return Place(paragraph: 0, offset: 0, total: total)
    }
    let passage = passages[index]
    let along = min(position - starts[index], passage.text.utf16.count - 1)
    return Place(paragraph: passage.paragraph, offset: passage.offset + along, total: total)
  }

  private func passage(at position: Int) -> Int? {
    guard position < length else { return nil }
    return starts.lastIndex { $0 <= position }
  }

  // MARK: Saying it

  /// What to say from there, from the start of its sentence. Nil at the end.
  public func piece(at position: Int) -> Piece? {
    guard let index = passage(at: position) else { return nil }
    let text = passages[index].text
    var piece: Range<String.Index>?
    for sentence in sentences(of: index)
    where text.distance(to: sentence.upperBound) > position - starts[index] {
      guard let begun = piece else {
        piece = sentence
        continue
      }
      let both = begun.lowerBound..<sentence.upperBound
      if text[both].utf16.count > Self.pieceLength { break }
      piece = both
    }
    return piece.map {
      Piece(start: starts[index] + text.distance(to: $0.lowerBound), text: String(text[$0]))
    }
  }

  /// To the start of a sentence about that many characters on, or back.
  public func skip(from position: Int, by characters: Int) -> Int {
    let target = max(0, position + characters)
    guard let index = passage(at: target) else { return length }
    let text = passages[index].text
    let along = target - starts[index]
    guard
      let sentence = sentences(of: index).first(where: { text.distance(to: $0.upperBound) > along })
    else { return length }
    let start = starts[index] + text.distance(to: sentence.lowerBound)
    // On from within a long one is to the next.
    return characters > 0 && start <= position
      ? starts[index] + text.distance(to: sentence.upperBound) : start
  }

  /// Some languages, and transcripts, have nothing to say where a sentence ends.
  private func cut(_ sentence: Substring) -> [Range<String.Index>] {
    var parts: [Range<String.Index>] = []
    var rest = sentence
    while let limit = rest.index(
      rest.startIndex, offsetBy: Self.pieceLength, limitedBy: rest.endIndex), limit < rest.endIndex
    {
      let space = rest[..<limit].lastIndex(of: " ").map(rest.index(after:))
      parts.append(rest.startIndex..<(space ?? limit))
      rest = rest[(space ?? limit)...]
    }
    if !rest.isEmpty { parts.append(rest.startIndex..<rest.endIndex) }
    return parts
  }

  /// All of the passage, each with the space after it.
  private func sentences(of index: Int) -> [Range<String.Index>] {
    let text = passages[index].text
    // What goes on in small letters was only an abbreviation.
    let end = /[.!?…।۔؟]+["'”’)\]]*\s+(?![\p{Ll}\s])|[。！？]+[」』”’）]*\s*/
    var ends = text.matches(of: end).map(\.range.upperBound)
    if ends.last != text.endIndex { ends.append(text.endIndex) }
    return zip([text.startIndex] + ends, ends).flatMap { cut(text[$0..<$1]) }
  }
}

extension String {
  fileprivate func distance(to index: Index) -> Int { index.utf16Offset(in: self) }
}
