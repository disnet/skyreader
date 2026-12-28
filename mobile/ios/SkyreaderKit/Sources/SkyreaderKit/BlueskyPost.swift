import Foundation

/// What a Bluesky post about an article says, planned as the web app does it
/// (`frontend/src/lib/utils/blueskyPost.ts`). Bluesky shows a card for the article or images,
/// never both, so a post with its quotes as images carries the article's link in its text. Every
/// post ends on a link to the article's Discussion page.
public struct BlueskyPost: Equatable, Sendable {
  /// As Bluesky counts them, which is as Swift does: 👩‍👩‍👧 is one.
  public static let limit = 300
  public static let maxQuotes = 4

  public private(set) var text = ""
  /// Where the article's link is in `text`.
  public private(set) var linkText: String?
  public private(set) var discussionURL: String?
  /// Where that link is in `text`.
  public private(set) var discussionText: String?
  /// The quotes to be made images of.
  public private(set) var images: [String] = []
  /// What was written had to be cut to fit.
  public private(set) var isTrimmed = false

  /// `server` is where Skyreader's own is, which says where its Discussion pages are.
  public init(
    saying words: String, quoting quotes: [String], asImages: Bool, about article: String,
    server: URL
  ) {
    let words = words.trimmed
    let quotes = quotes.map(\.trimmed).filter { !$0.isEmpty }.prefix(Self.maxQuotes)
    var links: [String] = []
    var body = [words]
    if asImages, !quotes.isEmpty {
      images = Array(quotes)
      let link = Self.shortened(Self.display(article), to: 32)
      linkText = link
      links.append(link)
    } else {
      body += quotes.map { "“\($0.replacing(/\s*\n\s*/, with: " "))”" }
    }
    if let page = Self.discussionPage(of: article, server: server) {
      discussionURL = page.url
      discussionText = page.text
      links.append("Discussion: " + page.text)
    }
    // The links stay whole, whatever was written.
    let tail = links.joined(separator: "\n")
    let written = body.filter { !$0.isEmpty }.joined(separator: "\n\n")
    let gap = written.isEmpty || tail.isEmpty ? "" : "\n\n"
    let fitted = Self.fit(written, into: Self.limit - (gap + tail).count)
    isTrimmed = fitted != written
    text = fitted + (fitted.isEmpty ? "" : gap) + tail
  }

  /// Cut between words where that's not far off, with an ellipsis.
  static func fit(_ text: String, into room: Int) -> String {
    if text.count <= room { return text }
    if room <= 1 { return "" }
    var cut = String(text.prefix(room - 1))
    if let space = cut.lastIndex(where: \.isWhitespace),
      Double(cut.distance(from: cut.startIndex, to: space)) > 0.7 * Double(cut.count)
    {
      cut = String(cut[..<space])
    } else if let part = cut.firstMatch(of: /(^|\s)(https?:\/\/|[#＃])\S*$/) {
      // The start of an address or a tag would still be one, to somewhere else.
      cut = String(cut[..<part.range.lowerBound])
    }
    while cut.last?.isWhitespace == true { cut.removeLast() }
    return cut + "…"
  }

  private static func shortened(_ text: String, to length: Int) -> String {
    text.count > length ? text.prefix(length - 1) + "…" : text
  }

  /// As Bluesky shows a link: no scheme, nor "www.".
  private static func display(_ address: String) -> String {
    guard let url = URL.ofLink(address),
      let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
      let host = parts.host?.lowercased()
    else { return address }
    let path = parts.percentEncodedPath
    return (host.hasPrefix("www.") ? String(host.dropFirst(4)) : host)
      + (parts.port.map { ":\($0)" } ?? "") + (path == "/" ? "" : path)
      + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
  }

  /// `linkPageUrl` in `frontend/src/lib/constants/linkPages.ts`.
  private static func discussionPage(
    of article: String, server: URL
  ) -> (url: String, text: String)? {
    guard article.utf16.count <= 2048, let url = URL.ofLink(article),
      var parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
      ["http", "https"].contains(parts.scheme?.lowercased()), parts.host?.contains(".") == true
    else { return nil }
    parts.fragment = nil
    if parts.percentEncodedPath.isEmpty { parts.percentEncodedPath = "/" }
    guard let address = parts.string else { return nil }
    let (scheme, pages) =
      switch server.host() {
      case "api.skyreader.app": ("https://", "read.skyreader.app")
      case let host? where host.hasSuffix(".skyreader.app"):
        ("https://", "staging-read.skyreader.app")
      default: ("http://", "127.0.0.1:5175/link")
      }
    return (
      "\(scheme)\(pages)/\(address)", "\(pages)/\(shortened(display(article), to: 20))"
    )
  }
}
