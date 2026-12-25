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
  enum Font: String, Codable {
    case serif
    case sans = "sans-serif"
  }
  static let sizes = 14...40

  var layout = Layout.pages
  var font = Font.serif
  var fontSize = 18
}

enum SelectionUnit: String, Codable { case word, sentence, paragraph }

enum ReaderCommand: Encodable {
  case open(ReaderArticle, settings: ReaderSettings)
  case settings(ReaderSettings)
  case highlightSelection(note: Bool)
  case growSelection(SelectionUnit)
  case setNote(id: String, note: String)
  case removeHighlight(id: String)
  case deselect
  case goTo(fraction: Double)

  private enum Key: CodingKey {
    case type, html, url, pictures, title, byline, highlights, place, settings, note, unit, id,
      fraction
  }

  func encode(to encoder: any Encoder) throws {
    var message = encoder.container(keyedBy: Key.self)
    switch self {
    case .open(let article, let settings):
      try message.encode("open", forKey: .type)
      try message.encode(article.html, forKey: .html)
      try message.encode(article.url, forKey: .url)
      try message.encode(article.pictures, forKey: .pictures)
      try message.encode(article.title, forKey: .title)
      try message.encodeIfPresent(article.byline, forKey: .byline)
      try message.encode(article.highlights, forKey: .highlights)
      try message.encodeIfPresent(article.place, forKey: .place)
      try message.encode(settings, forKey: .settings)
    case .settings(let settings):
      try message.encode("settings", forKey: .type)
      try message.encode(settings, forKey: .settings)
    case .highlightSelection(let note):
      try message.encode("highlightSelection", forKey: .type)
      try message.encode(note, forKey: .note)
    case .growSelection(let unit):
      try message.encode("growSelection", forKey: .type)
      try message.encode(unit, forKey: .unit)
    case .setNote(let id, let note):
      try message.encode("setNote", forKey: .type)
      try message.encode(id, forKey: .id)
      try message.encode(note, forKey: .note)
    case .removeHighlight(let id):
      try message.encode("removeHighlight", forKey: .type)
      try message.encode(id, forKey: .id)
    case .deselect:
      try message.encode("deselect", forKey: .type)
    case .goTo(let fraction):
      try message.encode("goTo", forKey: .type)
      try message.encode(fraction, forKey: .fraction)
    }
  }
}

enum ReaderEvent: Decodable {
  case ready
  case opened(ms: Int)
  case place(Place, fraction: Double, page: Int?, pages: Int?)
  case selection(active: Bool, unit: SelectionUnit)
  case highlightSaved(ReaderHighlight, note: Bool)
  case highlightRemoved(id: String)
  case highlightTapped(id: String?)
  case touched(drag: Bool)
  case selectionTooLong
  case linkTapped(URL)

  private enum Key: CodingKey {
    case type, ms, place, fraction, page, pages, active, highlight, note, id, url, drag, unit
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
        page: try message.decodeIfPresent(Int.self, forKey: .page),
        pages: try message.decodeIfPresent(Int.self, forKey: .pages))
    case "selection":
      self = .selection(
        active: try message.decode(Bool.self, forKey: .active),
        unit: try message.decode(SelectionUnit.self, forKey: .unit))
    case "highlightSaved":
      self = .highlightSaved(
        try message.decode(ReaderHighlight.self, forKey: .highlight),
        note: try message.decode(Bool.self, forKey: .note))
    case "highlightRemoved":
      self = .highlightRemoved(id: try message.decode(String.self, forKey: .id))
    case "highlightTapped":
      self = .highlightTapped(id: try message.decodeIfPresent(String.self, forKey: .id))
    case "touched": self = .touched(drag: try message.decode(Bool.self, forKey: .drag))
    case "selectionTooLong": self = .selectionTooLong
    case "linkTapped": self = .linkTapped(try message.decode(URL.self, forKey: .url))
    case let type:
      throw DecodingError.dataCorruptedError(
        forKey: .type, in: message, debugDescription: "Unknown message \(type)")
    }
  }
}
