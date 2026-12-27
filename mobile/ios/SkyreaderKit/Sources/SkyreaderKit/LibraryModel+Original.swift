import Foundation

/// A saved PDF's own file, to be seen as it was printed.
public enum OriginalFile: Equatable, Sendable {
  case pdf(Data)
  /// Skyreader answered, but not with the file: it's gone from its site, say.
  case missing
  /// It isn't on the phone, and there's no connection.
  case unreachable
}

/// Where a PDF's printed pages were left. Mirrors `PdfPlace` in
/// `frontend/src/lib/utils/pdfPlace.ts`.
public struct PrintedPlace: Equatable, Sendable {
  /// Counted from 1: the one in the middle of the screen.
  public var page: Int
  /// How far down it the middle is, 0 to 1.
  public var at: Double
  public var pages: Int?

  public init(page: Int, at: Double, pages: Int?) {
    self.page = page
    self.at = at
    self.pages = pages
  }

  init?(_ json: JSONValue?) {
    guard let page = json?["page"]?.number.flatMap(Int.init(exactly:)), page >= 1,
      let at = json?["at"]?.number, (0...1).contains(at)
    else { return nil }
    self.init(page: page, at: at, pages: json?["pages"]?.number.flatMap(Int.init(exactly:)))
  }

  /// How far through, 0 to 1, in tenths of a page as on the web, so that it's begun once opened.
  var fraction: Double? {
    guard let pages, pages >= page else { return nil }
    let reached = ((Double(page - 1) + at) * 10).rounded()
    return min(1, max(1, reached) / Double(pages * 10))
  }

  var json: JSONValue {
    var place: [String: JSONValue] = ["page": .number(Double(page)), "at": .number(at)]
    if let pages { place["pages"] = .number(Double(pages)) }
    return .object(place)
  }
}

extension Save {
  public var printedPlace: PrintedPlace? { PrintedPlace(pdfPlace) }
}

extension LibraryModel {
  /// Among the pictures of a save's text, and gone when they go.
  private nonisolated static let original = "original"

  /// The phone's own if it has been opened before, or else fetched and kept. A save's file is
  /// never replaced by another.
  public func original(of save: Save) async -> OriginalFile {
    let (store, rkey) = (store, save.rkey)
    let kept = await Task.detached { try? store.picture(Self.original, in: rkey) }.value
    if let kept { return .pdf(kept.data) }
    do {
      let data = try await client.send("GET", "/api/saved/\(rkey)/file", body: nil)
      // Some have a few bytes of something else first.
      guard data.prefix(1024).range(of: Data("%PDF-".utf8)) != nil else { return .missing }
      await Task.detached {
        try? store.keep(Picture(data: data, type: "application/pdf"), Self.original, in: rkey)
      }.value
      return .pdf(data)
    } catch SkyreaderError.http {
      return .missing
    } catch {
      return .unreachable
    }
  }

  /// For the reader's other devices, and the next time.
  public func share(_ place: PrintedPlace, in rkey: String) {
    guard library.saves[rkey] != nil else { return }
    perform(.pdfPlace(save: rkey, place: place.json))
  }
}
