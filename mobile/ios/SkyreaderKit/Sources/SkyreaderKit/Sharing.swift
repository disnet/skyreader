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
  /// The post it is, if it's from a site the reader follows.
  var post: Post?
  /// What the reader has done to the post already, to be done to its save.
  var then: [Action]?
  /// The server has it, and the library didn't yet.
  var wasSent: Bool?
  /// It's this file, not a page. The outbox has the file itself.
  var file: File?
  /// Since when the share sheet has been sending it, so the app doesn't as well.
  public var sending: Date?

  /// A sheet that was closed, or that iOS ended, never says it's done.
  var isBeingSent: Bool { sending.map { abs($0.timeIntervalSinceNow) < 60 } ?? false }

  public struct Source: Codable, Equatable, Sendable {
    public var url: String
    public var title: String
  }

  struct File: Codable, Equatable, Sendable {
    /// As the server's addresses for each spell it, and the files' own names.
    enum Kind: String, Codable, Sendable { case pdf, epub }
    var name: String
    var kind: Kind
    /// How many times the server had trouble with it.
    var failures: Int?
  }

  struct Post: Codable, Equatable, Sendable {
    /// The subscription's rkey.
    var site: String
    var id: String
    var kind: Site.Kind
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

  /// A PDF or an EPUB, by what its name ends in.
  init?(file: URL, did: String) {
    guard let kind = File.Kind(rawValue: file.pathExtension.lowercased()) else { return nil }
    self.did = did
    url = ""
    article = Article(title: file.deletingPathExtension().lastPathComponent)
    self.file = File(name: file.lastPathComponent, kind: kind)
  }

  /// What to call it until the server says.
  var name: String {
    if let title = article.title, !title.isEmpty { return title }
    return url.replacing(/^https?:\/\/(www\.)?/.ignoresCase(), with: "")
  }

  /// A newsletter's may have no address.
  init(_ post: SitePost, from site: Site, did: String) {
    self.did = did
    url = post.webAddress ?? ""
    article = Article(
      title: post.title, author: post.author,
      description: post.excerpt.isEmpty ? nil : post.excerpt,
      domain: post.webURL?.host ?? site.title, image: post.image,
      published: post.published.formatted(.iso8601))
    self.post = Post(site: site.rkey, id: post.id, kind: site.kind)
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

  public static func newRkey() -> String {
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

  /// With the file it's of, which is copied.
  func add(_ page: SharedPage, copying original: URL) throws {
    guard let copy = contents(of: page) else { return }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    do {
      try FileManager.default.copyItem(at: original, to: copy)
      try add(page)
    } catch {
      remove(page)
      throw error
    }
  }

  /// Where the file it's of is.
  func contents(of page: SharedPage) -> URL? {
    page.file.map { folder.appendingPathComponent("\(page.rkey).\($0.kind.rawValue)") }
  }

  public func remove(_ page: SharedPage) {
    for file in [file(page), contents(of: page)] {
      if let file { try? FileManager.default.removeItem(at: file) }
    }
  }

  /// Oldest first.
  func pages(for did: String) -> [SharedPage] {
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    return (files ?? []).filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
      .compactMap { try? JSONDecoder().decode(SharedPage.self, from: Data(contentsOf: $0)) }
      .filter { $0.did == did }
  }

  /// Everything in it, but for one reader's.
  public func clear(except did: String? = nil) {
    let kept = did.map { Set(pages(for: $0).map(\.rkey)) } ?? []
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    for file in files ?? [] where !kept.contains(file.deletingPathExtension().lastPathComponent) {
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
    if let post = page.post {
      do {
        // Left without a mere summary, it's looked for again when it's opened.
        let (html, isWhole) = try await fullText(of: post, at: page.url)
        if isWhole { (article.content, article.wordCount) = (html, wordCount(of: html)) }
      } catch SkyreaderError.http(status: 404, _) {
        // Gone since, or its site isn't followed any more. The link is saved all the same.
      }
      isFromPage = false
    } else if !isFromPage || page.isPost, let read = try await read(page.url),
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
      var source: String
      var itemGuid: String?
      var updateContent: Bool
      var title, author, description, content, domain, image, publishedAt: String?
      var wordCount: Int?
      var doi, contentType, finalUrl, captureMethod: String?
      var savedFromUrl, savedFromTitle: String?
    }
    let body = Body(
      url: page.url, rkey: page.rkey, source: page.post?.kind.rawValue ?? "url",
      itemGuid: page.post?.id,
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
      return (
        .refused("You’ve reached this month’s limit for saving links. It starts over on the 1st."),
        page.rkey
      )
    } catch let error as SkyreaderError
      where error == .http(status: 403, message: "scope_upgrade_required")
    {
      // Signing in again puts it right.
      throw error
    } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429 {
      return (.refused("Skyreader couldn’t save this page."), page.rkey)
    }
  }

  /// A post's own text, or its page's when the feed only has a summary and the page has more.
  /// When the page can't be asked just now, that's the summary if it will do, and an error if not.
  func fullText(
    of post: SharedPage.Post, at url: String?, orSummary summaryWillDo: Bool = false
  ) async throws -> (html: String, isWhole: Bool) {
    let (html, isWhole) = try await text(ofPost: post.id, in: post.site)
    if isWhole { return (html, true) }
    guard let url, !url.isEmpty else { return (html, false) }
    let page: SharedPage.Article?
    do {
      page = try await read(url)
    } catch  where summaryWillDo && !html.trimmed.isEmpty {
      page = nil
    }
    guard let page, page.isReadable, let content = page.content, content.count > html.count
    else { return (html, false) }
    return (content, true)
  }

  private func wordCount(of html: String) -> Int {
    html.replacing(/<[^>]*>/, with: " ").replacing("&nbsp;", with: " ")
      .split(whereSeparator: \.isWhitespace).count
  }

  func extract(_ url: String) async throws -> SharedPage.Article {
    try await post("/api/extract", ["url": url])
  }

  /// The page as Skyreader reads it. Nil if it can't: the link is saved all the same.
  private func read(_ url: String) async throws -> SharedPage.Article? {
    do {
      return try await extract(url)
    } catch SkyreaderError.blocked {
      return nil
    } catch SkyreaderError.http(let status, _) where ![429, 503].contains(status) {
      return nil
    } catch SkyreaderError.unreadable {
      return nil
    } catch let error as URLError where error.code == .timedOut {
      return nil
    }
  }
}
