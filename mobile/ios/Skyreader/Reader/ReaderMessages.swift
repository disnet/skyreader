import Foundation
import SkyreaderKit

// What the reader page and the app say to each other: mobile/reader/messages.ts, which
// explains each message.

struct QuoteSelector: Codable, Hashable {
  var type = "TextQuoteSelector"
  var exact: String
  var prefix: String?
  var suffix: String?
}

/// The fields of a highlight the page needs. The rest stay in the library (`JSONValue`).
struct ReaderHighlight: Codable, Hashable, Identifiable {
  var id: String
  var selector: QuoteSelector
  var createdAt: Double
  var note: String?
  var passage: String?
}

/// What `open` puts on the page.
struct ReaderArticle {
  var html: String
  var url: String
  var pictures: String
  var title: String
  var byline: String?
  var highlights: [ReaderHighlight]
  var place: Place?
}

struct ReaderSettings: Codable, Hashable {
  enum Layout: String, Codable { case scroll, pages }
  /// As in shared/reader/fonts.ts.
  enum Font: String, Codable, CaseIterable {
    case serif, literata
    case sans = "sans-serif"
    case mono
  }
  static let sizes = 14...40

  var layout = Layout.pages
  var font = Font.serif
  var fontSize = 18
}

/// A part of the page, as it's on the screen.
struct ReaderBox: Codable, Equatable {
  var x, y, width, height: Double
  var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

enum SelectionUnit: String, Codable { case word, sentence, paragraph }

/// The article folded down to its highlights and headings.
struct ReaderOutline: Decodable {
  struct Highlight: Decodable, Identifiable {
    var id: String
    /// Where it is on the page's screen.
    var y: Double
    /// The text folded away before it, a line per block.
    var before: [String]
  }
  struct Heading: Decodable {
    var text: String
    var y: Double
    var highlights: Int
    /// The part being read.
    var isHere: Bool
  }
  var highlights: [Highlight] = []
  var after: [String] = []
  var headings: [Heading] = []
}

enum FoldedItem: Hashable, Sendable {
  case highlight(String)
  case heading(Int)
}

enum ReaderCommand: Encodable {
  case open(ReaderArticle, settings: ReaderSettings, top: Double)
  case settings(ReaderSettings, top: Double)
  case growHighlight
  case setNote(id: String, note: String)
  case removeHighlight(id: String)
  case deselect
  case marks
  case outline
  case show(FoldedItem, y: Double)
  case videoAt(id: String?, seconds: Int)
  case speech
  case follow(Place, atEnd: Bool)

  private enum Key: CodingKey {
    case type, html, url, pictures, title, byline, highlights, place, settings, top, note, id
    case highlight, heading, y, seconds, atEnd
  }

  func encode(to encoder: any Encoder) throws {
    var message = encoder.container(keyedBy: Key.self)
    switch self {
    case .open(let article, let settings, let top):
      try message.encode("open", forKey: .type)
      try message.encode(article.html, forKey: .html)
      try message.encode(article.url, forKey: .url)
      try message.encode(article.pictures, forKey: .pictures)
      try message.encode(article.title, forKey: .title)
      try message.encodeIfPresent(article.byline, forKey: .byline)
      try message.encode(article.highlights, forKey: .highlights)
      try message.encodeIfPresent(article.place, forKey: .place)
      try message.encode(settings, forKey: .settings)
      try message.encode(top, forKey: .top)
    case .settings(let settings, let top):
      try message.encode("settings", forKey: .type)
      try message.encode(settings, forKey: .settings)
      try message.encode(top, forKey: .top)
    case .growHighlight:
      try message.encode("growHighlight", forKey: .type)
    case .setNote(let id, let note):
      try message.encode("setNote", forKey: .type)
      try message.encode(id, forKey: .id)
      try message.encode(note, forKey: .note)
    case .removeHighlight(let id):
      try message.encode("removeHighlight", forKey: .type)
      try message.encode(id, forKey: .id)
    case .deselect:
      try message.encode("deselect", forKey: .type)
    case .marks:
      try message.encode("marks", forKey: .type)
    case .outline:
      try message.encode("outline", forKey: .type)
    case .show(let item, let y):
      try message.encode("show", forKey: .type)
      switch item {
      case .highlight(let id): try message.encode(id, forKey: .highlight)
      case .heading(let number): try message.encode(number, forKey: .heading)
      }
      try message.encode(y, forKey: .y)
    case .videoAt(let id, let seconds):
      try message.encode("videoAt", forKey: .type)
      try message.encode(id, forKey: .id)
      try message.encode(seconds, forKey: .seconds)
    case .speech:
      try message.encode("speech", forKey: .type)
    case .follow(let place, let atEnd):
      try message.encode("follow", forKey: .type)
      try message.encode(place, forKey: .place)
      try message.encode(atEnd, forKey: .atEnd)
    }
  }
}

enum ReaderEvent: Decodable {
  case ready
  case opened(ms: Int)
  case place(Place, fraction: Double, atEnd: Bool, page: Int?, pages: Int?)
  case selecting(active: Bool)
  case highlightSaved(ReaderHighlight)
  case highlightRemoved(id: String)
  case highlightTapped(id: String?)
  case highlightAt(ReaderBox?, grow: SelectionUnit?)
  case touched(drag: Bool)
  case selectionTooLong
  case marks(at: [Double], headings: Int)
  case outline(ReaderOutline)
  case speech(Narration)
  case shown(highlights: [Double], headings: [Double])
  case linkTapped(String, text: String, ReaderBox)
  case footnote(shown: Bool)
  case leapt(from: Place)
  case pictureTapped(String, whole: String?, alt: String, ReaderBox)
  case videoTapped(id: String, start: Int)

  private enum Key: CodingKey {
    case type, ms, place, fraction, atEnd, page, pages, active, highlight, id, box, grow, url, text,
      drag, at, highlights, headings, shown, from, src, whole, alt, start, passages, total
  }

  init(from decoder: any Decoder) throws {
    let message = try decoder.container(keyedBy: Key.self)
    switch try message.decode(String.self, forKey: .type) {
    case "ready": self = .ready
    case "opened": self = .opened(ms: try message.decode(Int.self, forKey: .ms))
    case "place":
      self = .place(
        try message.decode(Place.self, forKey: .place),
        fraction: try message.decode(Double.self, forKey: .fraction),
        atEnd: try message.decode(Bool.self, forKey: .atEnd),
        page: try message.decodeIfPresent(Int.self, forKey: .page),
        pages: try message.decodeIfPresent(Int.self, forKey: .pages))
    case "selecting": self = .selecting(active: try message.decode(Bool.self, forKey: .active))
    case "highlightSaved":
      self = .highlightSaved(try message.decode(ReaderHighlight.self, forKey: .highlight))
    case "highlightRemoved":
      self = .highlightRemoved(id: try message.decode(String.self, forKey: .id))
    case "highlightTapped":
      self = .highlightTapped(id: try message.decodeIfPresent(String.self, forKey: .id))
    case "highlightAt":
      self = .highlightAt(
        try message.decodeIfPresent(ReaderBox.self, forKey: .box),
        grow: try message.decodeIfPresent(SelectionUnit.self, forKey: .grow))
    case "touched": self = .touched(drag: try message.decode(Bool.self, forKey: .drag))
    case "selectionTooLong": self = .selectionTooLong
    case "marks":
      self = .marks(
        at: try message.decode([Double].self, forKey: .at),
        headings: try message.decode(Int.self, forKey: .headings))
    case "outline": self = .outline(try ReaderOutline(from: decoder))
    case "speech":
      self = .speech(
        Narration(
          try message.decode([Narration.Passage].self, forKey: .passages),
          total: try message.decode(Int.self, forKey: .total)))
    case "shown":
      self = .shown(
        highlights: try message.decode([Double].self, forKey: .highlights),
        headings: try message.decode([Double].self, forKey: .headings))
    case "linkTapped":
      self = .linkTapped(
        try message.decode(String.self, forKey: .url),
        text: try message.decode(String.self, forKey: .text),
        try message.decode(ReaderBox.self, forKey: .box))
    case "footnote": self = .footnote(shown: try message.decode(Bool.self, forKey: .shown))
    case "leapt": self = .leapt(from: try message.decode(Place.self, forKey: .from))
    case "pictureTapped":
      self = .pictureTapped(
        try message.decode(String.self, forKey: .src),
        whole: try message.decodeIfPresent(String.self, forKey: .whole),
        alt: try message.decode(String.self, forKey: .alt),
        try message.decode(ReaderBox.self, forKey: .box))
    case "videoTapped":
      self = .videoTapped(
        id: try message.decode(String.self, forKey: .id),
        start: try message.decode(Int.self, forKey: .start))
    case let type:
      throw DecodingError.dataCorruptedError(
        forKey: .type, in: message, debugDescription: "Unknown message \(type)")
    }
  }
}
