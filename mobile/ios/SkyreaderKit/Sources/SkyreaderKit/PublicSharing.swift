import Foundation

/// Something that everyone can see.
public enum PublicAct: Equatable, Sendable { case recommend, linkblog, bluesky, margin }

/// The reader's sign-in doesn't let Skyreader do this. Signing in again with `features` would.
public struct PermissionNeeded: Error, Equatable {
  public var act: PublicAct
  public var features: [String]
}

/// It was shared from somewhere else, and the phone hadn't heard. What was written isn't there.
public struct AlreadyOnLinkblog: Error, Equatable {}

/// `PublicationMeta` in `backend/src/services/linkblog-sync.ts`.
public struct Linkblog: Decodable, Equatable, Sendable {
  public var name: String
  /// Which app's it is. Some take a permission of their own.
  var format: String
  /// The reader deleted it.
  public var disabled: Bool
}

/// What the reader has made public, as far as the phone knows. None of it is kept: it's asked
/// for when it's to be shown.
public struct PublicSharing: Sendable {
  public internal(set) var linkblog: Linkblog?
  /// By `pageKey`.
  var recommended: Set<String> = []
  /// Counts the changes, so that an older answer doesn't undo one.
  var changes = 0
  /// The links on the linkblog: the rkey of each, by the page it's to. Nil until it's known.
  var posts: [String: String]?
  /// Those made since the app started, and the rkeys of those taken down: the server's list is
  /// behind on both.
  var newPosts: [String: String] = [:]
  var removedPosts: Set<String> = []

  public func isRecommended(_ address: String) -> Bool {
    pageKey(address).map(recommended.contains) ?? false
  }

  public func isOnLinkblog(_ address: String) -> Bool { post(of: address) != nil }

  func post(of address: String) -> String? {
    guard let key = pageKey(address) else { return nil }
    return newPosts[key] ?? posts?[key].flatMap { removedPosts.contains($0) ? nil : $0 }
  }
}

/// A quote as an image for a Bluesky post.
public struct QuoteImage: Sendable {
  public var data: Data
  /// Such as `image/png`.
  public var type: String
  public var width: Int
  public var height: Int

  public init(data: Data, type: String, width: Int, height: Int) {
    self.data = data
    self.type = type
    self.width = width
    self.height = height
  }
}

/// These need a connection, and say when they fail: nothing goes public later, by itself.
extension LibraryModel {
  /// The most a linkblog note can have, in UTF-16 units.
  public static let maxLinkblogNote = 3000

  /// Asks what's public already. What can't be had is left as it was.
  public func loadPublicSharing() async {
    let changes = sharing.changes
    async let recommends = try? client.recommends()
    async let linkblog = try? client.linkblog()
    async let posts: Void? = try? loadLinkblogPosts()
    if let recommends = await recommends, changes == sharing.changes {
      sharing.recommended = Set(recommends.compactMap(pageKey))
    }
    if let linkblog = await linkblog { sharing.linkblog = linkblog }
    _ = await posts
  }

  /// Shown at once, and undone if it fails.
  public func recommend(_ save: Save, _ isOn: Bool) async throws {
    guard let key = pageKey(save.url) else { return }
    func show(_ isOn: Bool) {
      sharing.changes += 1
      if isOn { sharing.recommended.insert(key) } else { sharing.recommended.remove(key) }
    }
    show(isOn)
    do {
      try await asking(for: .recommend) {
        if isOn {
          try await client.recommend(
            save.url, title: save.displayTitle, document: save.standardDocument)
        } else {
          try await client.stopRecommending(save.url)
        }
      }
    } catch {
      show(!isOn)
      throw error
    }
  }

  // MARK: The linkblog

  /// The same `rkey` again is the same post, so one whose answer was lost isn't made twice.
  public func shareToLinkblog(_ save: Save, note: String, rkey: String) async throws {
    guard let key = pageKey(save.url) else { return }
    // The server doesn't look whether it's there already.
    if sharing.posts == nil { try await loadLinkblogPosts() }
    if let there = sharing.post(of: save.url), there != rkey { throw AlreadyOnLinkblog() }
    do {
      try await asking(for: .linkblog) {
        try await client.shareToLinkblog(save, note: note.trimmed, rkey: rkey)
      }
    } catch {
      // It may be there all the same, so the next try has to look.
      sharing.posts = nil
      throw error
    }
    sharing.newPosts[key] = rkey
  }

  public func takeOffLinkblog(_ save: Save) async throws {
    guard let key = pageKey(save.url), let rkey = sharing.post(of: save.url) else { return }
    try await asking(for: .linkblog) { try await client.takeOffLinkblog(rkey) }
    sharing.newPosts[key] = nil
    sharing.removedPosts.insert(rkey)
  }

  private func loadLinkblogPosts() async throws {
    guard let did = shared?.did else { return }
    let posts = try await client.linkblogPosts(of: did)
    let ours: [(String, String)] = posts.compactMap { post in
      guard post.isSkyreaders, let key = post.page.flatMap(pageKey) else { return nil }
      return (key, String(post.recordUri.split(separator: "/").last ?? ""))
    }
    sharing.posts = Dictionary(ours) { first, _ in first }
  }

  // MARK: Bluesky

  public func blueskyPost(
    about save: Save, saying words: String, quoting quotes: [String], asImages: Bool
  ) -> BlueskyPost {
    BlueskyPost(
      saying: words, quoting: quotes, asImages: asImages, about: save.url, server: client.baseURL)
  }

  /// `images` are of the post's own, in order. Answers with where the post is.
  public func send(_ post: BlueskyPost, about save: Save, images: [QuoteImage]) async throws -> URL
  {
    try await asking(for: .bluesky) {
      var sent: [BlueskyBody.Image] = []
      for (quote, image) in zip(post.images, images) {
        let blob = try await client.sendImage(image)
        // What the image says.
        var words = "Quote from “\(save.displayTitle)”: \(quote)"
        if words.utf16.count > 2000 {
          words = String(decoding: words.utf16.prefix(1999), as: UTF16.self) + "…"
        }
        sent.append(
          .init(
            image: blob, alt: words, aspectRatio: .init(width: image.width, height: image.height)))
      }
      var body = BlueskyBody(
        text: post.text, articleUrl: save.url, discussionUrl: post.discussionURL,
        discussionText: post.discussionText, langs: Locale.preferredLanguages.first.map { [$0] })
      if sent.isEmpty {
        body.title = save.displayTitle
        body.description = save.plainDescription
        body.imageUrl = save.image
      } else {
        body.linkText = post.linkText
        body.images = sent
      }
      return try await client.postToBluesky(body)
    }
  }

  // MARK: Highlights on Margin

  /// Gives each a public copy on Margin, or takes it down.
  public func makeHighlights(_ ids: [String], in rkey: String, public isPublic: Bool) async throws {
    // Another device may have done it already, and then there would be a second copy, or the
    // wrong one would be taken down.
    try await refresh()
    try await asking(for: .margin) {
      for id in ids {
        if isPublic { try await publish(id, in: rkey) } else { try await unpublish(id, in: rkey) }
      }
    }
  }

  private func publish(_ id: String, in rkey: String) async throws {
    guard let save = library.saves[rkey], let highlight = save.highlight(id),
      highlight["marginRkey"]?.string == nil, let note = MarginNote(highlight, in: save)
    else { return }
    let made = try await client.publish(note)
    guard case .object(var highlight) = library.saves[rkey]?.highlight(id),
      highlight["marginRkey"]?.string == nil
    else {
      // Removed meanwhile, or made public by another device.
      return try await client.deleteMarginNote(made.rkey)
    }
    highlight["marginUri"] = .string(made.uri)
    highlight["marginRkey"] = .string(made.rkey)
    highlight["marginNote"] = .string(note.note ?? "")
    change(highlight, id, in: rkey, ["marginUri", "marginRkey", "marginNote"])
    // Written meanwhile, so it isn't there yet.
    if highlight["note"]?.string ?? "" != note.note ?? "" {
      change(highlight, id, in: rkey, ["note"])
    }
  }

  private func unpublish(_ id: String, in rkey: String) async throws {
    guard let note = library.saves[rkey]?.highlight(id)?["marginRkey"]?.string else { return }
    // First, so that it's never said to be private while it's still there.
    try await client.deleteMarginNote(note)
    guard case .object(var highlight) = library.saves[rkey]?.highlight(id) else { return }
    for field in ["marginUri", "marginRkey", "marginNote"] { highlight[field] = nil }
    change(highlight, id, in: rkey, ["marginUri", "marginRkey", "marginNote"])
  }

  private func change(
    _ highlight: [String: JSONValue], _ id: String, in rkey: String, _ fields: [String]
  ) {
    perform(.highlight(save: rkey, id: id, .object(highlight), fields: fields))
  }

  private func asking<T>(for act: PublicAct, _ ask: () async throws -> T) async throws -> T {
    do {
      return try await ask()
    } catch SkyreaderError.http(status: 403, message: "scope_upgrade_required") {
      if act == .linkblog, sharing.linkblog == nil {
        sharing.linkblog = try? await client.linkblog()
      }
      // One kept with another app takes that app's permission, which asks for the linkblog's too.
      let others: Set = ["pckt", "offprint"]
      let format = sharing.linkblog.map(\.format).flatMap { others.contains($0) ? $0 : nil }
      let features: [String] =
        switch act {
        case .recommend: []
        case .linkblog: [format ?? "linkblog"]
        case .bluesky: ["blueskyPost"]
        case .margin: ["margin"]
        }
      throw PermissionNeeded(act: act, features: features)
    }
  }
}

extension Save {
  /// The post's own record, if it's from the Atmosphere: its author sees who recommends it.
  fileprivate var standardDocument: String? {
    itemGuid.flatMap {
      $0.wholeMatch(of: /at:\/\/[^\/]+\/site\.standard\.document\/[^\/]+/) == nil ? nil : $0
    }
  }
}

// MARK: - The server

/// `POST /api/v2/bluesky/post` (`backend/src/routes/bluesky.ts`).
struct BlueskyBody: Encodable {
  struct Image: Encodable {
    struct Size: Encodable { var width, height: Int }
    var image: JSONValue
    var alt: String
    var aspectRatio: Size
  }
  var text: String
  var articleUrl: String
  var linkText: String?
  var discussionUrl: String?
  var discussionText: String?
  /// For the article's card, which there is when there are no images.
  var title: String?
  var description: String?
  var imageUrl: String?
  var images: [Image]?
  var langs: [String]?
}

/// `ProxyDocument` in the backend, as much as says which link it is.
struct LinkblogPost: Decodable {
  struct Link: Decodable { var uri: String }
  var recordUri: String
  var siteUri: String?
  var skyreaderLinkblog: String?
  var links: [Link]?

  var page: String? { links?.first { $0.uri.contains(/^https?:\/\//.ignoresCase()) }?.uri }

  /// Made by Skyreader, which can take only its own down again.
  var isSkyreaders: Bool {
    skyreaderLinkblog == "https://skyreader.app/linkblog"
      || siteUri?.hasSuffix("/site.standard.publication/skyreader-links") == true
  }
}

extension SkyreaderClient {
  fileprivate func recommends() async throws -> [String] {
    struct Answer: Decodable {
      struct Recommend: Decodable { var url: String }
      var recommends: [Recommend]
    }
    let answer: Answer = try await get("/api/recommends")
    return answer.recommends.map(\.url)
  }

  fileprivate func recommend(_ url: String, title: String, document: String?) async throws {
    struct Body: Encodable {
      var url, title: String
      var documentUri: String?
    }
    try await send(
      "POST", "/api/recommends",
      body: JSONEncoder().encode(Body(url: url, title: title, documentUri: document)))
  }

  fileprivate func stopRecommending(_ url: String) async throws {
    try await send("DELETE", "/api/recommends", body: JSONEncoder().encode(["url": url]))
  }

  fileprivate func linkblog() async throws -> Linkblog {
    try await get("/api/linkblog/publication")
  }

  /// The latest hundred. None from one whose page the reader has hidden.
  fileprivate func linkblogPosts(of did: String) async throws -> [LinkblogPost] {
    struct Answer: Decodable { var documents: [LinkblogPost] }
    do {
      let answer: Answer = try await get("/api/linkblog/documents/\(did)")
      return answer.documents
    } catch SkyreaderError.http(status: 404, _) {
      return []
    }
  }

  fileprivate func shareToLinkblog(_ save: Save, note: String, rkey: String) async throws {
    struct Body: Encodable {
      var rkey, articleUrl, articleTitle: String
      var articleAuthor, excerpt, articleImage, note: String?
    }
    let body = Body(
      rkey: rkey, articleUrl: save.url, articleTitle: save.displayTitle,
      articleAuthor: save.author?.decodingEntities, excerpt: save.plainDescription,
      articleImage: save.image, note: note.isEmpty ? nil : note)
    try await send("POST", "/api/linkblog/share", body: JSONEncoder().encode(body))
  }

  fileprivate func takeOffLinkblog(_ rkey: String) async throws {
    try await send("DELETE", "/api/linkblog/share/\(rkey)", body: nil)
  }

  /// Answers with what the post is to have for it.
  fileprivate func sendImage(_ image: QuoteImage) async throws -> JSONValue {
    struct Answer: Decodable { var blob: JSONValue }
    let answer: Answer = try decode(
      await send("POST", "/api/v2/bluesky/image", body: image.data, type: image.type))
    return answer.blob
  }

  fileprivate func postToBluesky(_ body: BlueskyBody) async throws -> URL {
    struct Answer: Decodable { var url: URL }
    let answer: Answer = try decode(
      await send("POST", "/api/v2/bluesky/post", body: JSONEncoder().encode(body), isOnce: true))
    return answer.url
  }

  fileprivate func publish(_ note: MarginNote) async throws -> (uri: String, rkey: String) {
    struct Answer: Decodable { var uri, rkey: String }
    let answer: Answer = try decode(
      await send(
        "POST", "/api/integrations/margin/notes", body: JSONEncoder().encode(note), isOnce: true))
    return (answer.uri, answer.rkey)
  }
}
