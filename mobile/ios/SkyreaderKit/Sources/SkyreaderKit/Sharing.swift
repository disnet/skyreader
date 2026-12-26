import Foundation

/// A page the reader shared to Skyreader, to be saved.
public struct SharedPage: Codable, Equatable, Sendable {
  /// The save's own from the start, so sending it twice makes one save.
  public var rkey = newRkey()
  /// Whose library it's for.
  public var did: String
  /// As the browser spells it. A `URL` can spell it another way, and then it's another page.
  public var url: String
  public var article: Article
  /// The save whose text has the link to it, if that's where it's from.
  public var from: Source?
  /// Since when the share sheet has been sending it, so the app doesn't as well.
  public var sending: Date?

  /// A sheet that was closed, or that iOS ended, never says it's done.
  var isBeingSent: Bool { sending.map { abs($0.timeIntervalSinceNow) < 60 } ?? false }

  public struct Source: Codable, Equatable, Sendable {
    public var url: String
    public var title: String
  }

  /// What was read in the page, or by the server. As both POST /api/extract answers it and
  /// share/page.js gives it.
  public struct Article: Codable, Equatable, Sendable {
    public var title: String?
    public var author: String?
    public var description: String?
    public var content: String?
    public var domain: String?
    public var image: String?
    public var published: String?
    public var wordCount: Int?
    public var doi: String?
    public var contentType: String?
    public var finalUrl: String?

    var isReadable: Bool {
      guard let content else { return false }
      return content.contains(/<(img|picture|video|audio|iframe|svg|math)\b/.ignoresCase())
        || content.replacing(/<[^>]*>/, with: "").replacing("&nbsp;", with: " ").contains {
          !$0.isWhitespace
        }
    }
  }

  /// Nil for what isn't a web page.
  public init?(_ url: String, title: String? = nil, did: String) {
    guard url.contains(/^https?:\/\/[^\/\s]/.ignoresCase()) else { return nil }
    self.did = did
    self.url = url
    article = Article(title: title)
  }

  /// From what share/page.js found in the page.
  public init?(page: [String: Any], did: String) {
    guard let url = page["url"] as? String,
      let data = try? JSONSerialization.data(withJSONObject: page),
      let article = try? JSONDecoder().decode(Article.self, from: data)
    else { return nil }
    self.init(url, title: article.title, did: did)
    // One with its pictures written into it can be more than the server keeps. It then reads
    // the page itself.
    if article.isReadable, article.content!.utf8.count < 1_500_000 { self.article = article }
  }

  /// A Bluesky thread is more than its page shows, and the server reads all of it.
  var isPost: Bool { url.contains(/^https:\/\/(www\.)?bsky\.app\/profile\/[^\/]+\/post\//) }

  static func newRkey() -> String {
    let alphabet = Array("234567abcdefghijklmnopqrstuvwxyz")
    let microseconds = UInt64(Date().timeIntervalSince1970 * 1_000_000)
    // A TID, as frontend/src/lib/utils/tid.ts makes them.
    let value = microseconds << 10 | UInt64.random(in: 0..<1024)
    return String(stride(from: 60, through: 0, by: -5).map { alphabet[Int(value >> $0 & 31)] })
  }
}

/// Pages shared and not yet saved, as files both the app and its share sheet can reach. One
/// goes in before anything is sent, so closing the sheet, or having no connection, loses
/// nothing.
public struct Outbox: Sendable {
  private let folder: URL

  public init(folder: URL) { self.folder = folder }

  private func file(_ page: SharedPage) -> URL {
    folder.appendingPathComponent(page.rkey + ".json")
  }

  public func add(_ page: SharedPage) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try JSONEncoder().encode(page).write(to: file(page), options: .atomic)
  }

  public func remove(_ page: SharedPage) { try? FileManager.default.removeItem(at: file(page)) }

  /// Oldest first.
  func pages(for did: String) -> [SharedPage] {
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    return (files ?? []).sorted { $0.lastPathComponent < $1.lastPathComponent }
      .compactMap { try? JSONDecoder().decode(SharedPage.self, from: Data(contentsOf: $0)) }
      .filter { $0.did == did }
  }

  /// Everything in it, but for one reader's.
  public func clear(except did: String? = nil) {
    let kept = did.map { Set(pages(for: $0).map { $0.rkey + ".json" }) } ?? []
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    for file in files ?? [] where !kept.contains(file.lastPathComponent) {
      try? FileManager.default.removeItem(at: file)
    }
  }
}

public enum SharingResult: Equatable, Sendable {
  case saved
  /// It was in the library, and may have a better text now.
  case wasThere
  /// Skyreader won't have it, and why.
  case refused(String)
}

extension SkyreaderClient {
  /// Throws if it should be tried again later.
  public func save(_ page: SharedPage) async throws -> SharingResult {
    try await deliver(page).result
  }

  /// And which save it is. One that was there has an rkey of its own.
  func deliver(_ page: SharedPage) async throws -> (result: SharingResult, rkey: String) {
    var article = page.article
    var isFromPage = article.isReadable
    if !isFromPage || page.isPost, let read = try await read(page.url),
      !isFromPage || read.isReadable
    {
      article = read
      article.title = read.title ?? page.article.title
      isFromPage = false
    }
    let isReadable = article.isReadable
    struct Body: Encodable {
      var url: String
      var rkey: String
      var source = "url"
      var updateContent: Bool
      var title, author, description, content, domain, image, publishedAt: String?
      var wordCount: Int?
      var doi, contentType, finalUrl, captureMethod: String?
      var savedFromUrl, savedFromTitle: String?
    }
    let body = Body(
      url: page.url, rkey: page.rkey,
      // What the reader had open goes into a save that's already there. The server's own
      // reading could be the less of the two.
      updateContent: page.article.isReadable && isReadable, title: article.title,
      author: article.author, description: article.description,
      content: isReadable ? article.content : nil, domain: article.domain, image: article.image,
      publishedAt: article.published, wordCount: isReadable ? article.wordCount : nil,
      doi: article.doi, contentType: article.contentType, finalUrl: article.finalUrl,
      captureMethod: isReadable ? (isFromPage ? "live-dom" : "server") : nil,
      savedFromUrl: page.from?.url, savedFromTitle: page.from?.title)
    struct Answer: Decodable { var updated: Bool?, rkey: String? }
    do {
      let answer: Answer = try await post("/api/saved", body)
      return (answer.updated == true ? .wasThere : .saved, answer.rkey ?? page.rkey)
    } catch SkyreaderError.alreadySaved(let rkey) {
      return (.wasThere, rkey)
    } catch SkyreaderError.http(status: 409, _) {
      return (.wasThere, page.rkey)
    } catch SkyreaderError.http(status: 403, message: "url_save_limit_reached") {
      return (.refused("You’ve reached this month’s limit for saving links."), page.rkey)
    } catch let error as SkyreaderError
      where error == .http(status: 403, message: "scope_upgrade_required")
    {
      // Signing in again puts it right.
      throw error
    } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429 {
      return (.refused("Skyreader couldn’t save this page."), page.rkey)
    }
  }

  /// The page as Skyreader reads it. Nil if it can't: the link is saved all the same.
  private func read(_ url: String) async throws -> SharedPage.Article? {
    do {
      return try await post("/api/extract", ["url": url])
    } catch SkyreaderError.http(let status, _) where ![429, 503].contains(status) {
      return nil
    } catch SkyreaderError.unreadable {
      return nil
    } catch let error as URLError where error.code == .timedOut {
      return nil
    }
  }
}
