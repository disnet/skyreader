import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

public struct Picture: Sendable, Equatable {
  public var data: Data
  /// Such as `image/png`.
  public var type: String

  init(data: Data, type: String) {
    self.data = data
    self.type = type
  }

  /// Nil for an answer that isn't one, or is too large to keep.
  init?(_ data: Data, _ response: HTTPURLResponse) {
    guard (200..<300).contains(response.statusCode), !data.isEmpty, data.count <= 20_000_000,
      let type = response.mimeType?.lowercased(), type.hasPrefix("image/")
    else { return nil }
    self.init(data: data, type: type)
  }
}

/// Where a text says a picture is.
public enum PictureSource: Hashable, Sendable {
  case web(URL)
  /// A path in a book's file.
  case book(String)

  /// From what the reader page asks for: `?url=` or `?path=` (mobile/reader/article.ts).
  public init?(_ request: URL) {
    let items = URLComponents(url: request, resolvingAgainstBaseURL: false)?.queryItems ?? []
    if let path = items.first(where: { $0.name == "path" })?.value {
      self = .book(path)
    } else if let url = items.first(where: { $0.name == "url" })?.value.flatMap(URL.init),
      ["http", "https"].contains(url.scheme?.lowercased())
    {
      self = .web(url)
    } else {
      return nil
    }
  }

  var isInBook: Bool {
    if case .book = self { true } else { false }
  }

  var address: String {
    switch self {
    case .web(let url): url.absoluteString
    case .book(let path): "book:" + path
    }
  }

  /// Every picture in a text, near enough: the page cleans it properly and asks for what it
  /// shows, and one missed here is only fetched then.
  static func all(in html: String, of save: Save) -> [PictureSource] {
    let tag = /<img\b[^>]*>/.ignoresCase()
    let attribute = /\s(src|data-epub-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/.ignoresCase()
    var seen: Set<PictureSource> = []
    return html.matches(of: tag).compactMap { img in
      var found: [String: String] = [:]
      for match in img.output.matches(of: attribute) {
        found[match.1.lowercased()] = String(match.2 ?? match.3 ?? "").replacing("&amp;", with: "&")
      }
      let source: PictureSource? =
        if let path = found["data-epub-src"], !path.isEmpty {
          .book(path)
        } else {
          found["src"].flatMap { URL(string: $0, relativeTo: URL(string: save.url))?.absoluteURL }
            .flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? .web($0) : nil }
        }
      return source.flatMap { seen.insert($0).inserted ? $0 : nil }
    }
  }
}

extension URLRequest {
  /// Not over a mobile connection, or in Low Data Mode.
  mutating func waitForFreeConnection() {
    #if canImport(Darwin)
      allowsExpensiveNetworkAccess = false
      allowsConstrainedNetworkAccess = false
    #endif
  }
}

extension LibraryModel {
  /// Past this, pictures wait until their text is opened.
  private static let picturesLimit: Int64 = 1_000_000_000
  private static let atOnce = 4

  /// A picture in a text: the phone's own, or fetched and kept.
  public func picture(_ source: PictureSource, in rkey: String) async -> Picture? {
    let store = store
    let kept = await Task.detached { try? store.picture(source.address, in: rkey) }.value
    if let kept { return kept }
    guard let picture = try? await fetch(source, in: rkey, isAhead: false) else { return nil }
    _ = await keep(picture, source, in: rkey)
    return picture
  }

  /// Texts, and then their pictures: what makes the library readable with no connection.
  public func fetchForOffline() async {
    await fetchTexts()
    await fetchPictures()
  }

  /// Fetches the pictures of the texts that should be on the phone, over Wi-Fi only.
  func fetchPictures() async {
    guard isLoaded, hasSynced else { return }
    if let fetchingPictures { return await fetchingPictures.value }
    let task = Task {
      defer { fetchingPictures = nil }
      let store = store
      var seen: Set<String> = []
      let wanted = (library.inbox + library.shelf).filter {
        $0.wantsText && seen.insert($0.rkey).inserted
      }
      guard
        var pictured = await Task.detached(operation: {
          try? store.dropPictures(notIn: seen)
          return try? store.picturedVersions()
        }).value
      else { return }
      for save in wanted {
        let version = textVersions[save.rkey]
        guard let version, pictured[save.rkey] != version else { continue }
        let sources = await Task.detached {
          (try? store.text(of: save.rkey)).map { PictureSource.all(in: $0, of: save) } ?? []
        }.value
        guard await fetchAll(sources, in: save.rkey) else { return }
        pictured[save.rkey] = version
        try? store.setPictured(save.rkey, version: version)
      }
    }
    fetchingPictures = task
    await task.value
  }

  /// False if it had to stop: there's no free connection, or no more room.
  private func fetchAll(_ sources: [PictureSource], in rkey: String) async -> Bool {
    let store = store
    var left = await Task.detached {
      sources.filter { (try? store.hasPicture($0.address, in: rkey)) != true }
    }.value[...]
    while !left.isEmpty {
      guard let size = try? store.picturesSize(), size < Self.picturesLimit else { return false }
      let some = left.prefix(Self.atOnce)
      left = left.dropFirst(Self.atOnce)
      let goesOn = await withTaskGroup(of: Bool.self) { group in
        for source in some { group.addTask { await self.fetchAhead(source, in: rkey) } }
        var goesOn = true
        for await one in group where !one { goesOn = false }
        return goesOn
      }
      guard goesOn else { return false }
      // Skyreader gives a reader 300 a minute, and they may have a book open elsewhere.
      if !left.isEmpty, some.contains(where: \.isInBook) {
        do { try await client.wait(.seconds(1.2)) } catch { return false }
      }
    }
    return true
  }

  /// False if there's no use in asking for more now. Any other trouble is that picture's
  /// own: it's gone, or its site is.
  private func fetchAhead(_ source: PictureSource, in rkey: String) async -> Bool {
    do {
      guard let picture = try await fetch(source, in: rkey, isAhead: true) else { return true }
      return await keep(picture, source, in: rkey)
    } catch let error as URLError {
      return ![.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed]
        .contains(error.code)
    } catch SkyreaderError.signedOut, SkyreaderError.http(status: 429, _) {
      return false
    } catch {
      return true
    }
  }

  private func keep(_ picture: Picture, _ source: PictureSource, in rkey: String) async -> Bool {
    let store = store
    return await Task.detached {
      do {
        try store.keep(picture, source.address, in: rkey)
        return true
      } catch {
        return false
      }
    }.value
  }

  private func fetch(
    _ source: PictureSource, in rkey: String, isAhead: Bool
  ) async throws -> Picture? {
    switch source {
    case .book(let path):
      return try await client.picture(
        "/api/saved/\(rkey)/asset", ["path": path], isAhead: isAhead)
    case .web(let url):
      if let live = try await fetchLive(url, isAhead: isAhead) { return live }
      // The site no longer has it. Skyreader may have kept a copy.
      return try await client.picture(
        "/api/saved/\(rkey)/snapshot-image", ["url": url.absoluteString], isAhead: isAhead)
    }
  }

  private func fetchLive(_ url: URL, isAhead: Bool) async throws -> Picture? {
    // Old articles name their pictures http.
    var address = URLComponents(url: url, resolvingAgainstBaseURL: true)
    address?.scheme = "https"
    guard let url = address?.url else { return nil }
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.httpShouldHandleCookies = false
    if isAhead { request.waitForFreeConnection() }
    do {
      let (data, response) = try await web.send(request)
      return Picture(data, response)
    } catch let error as URLError
      where [.cannotFindHost, .cannotConnectToHost, .timedOut, .secureConnectionFailed]
      .contains(error.code)
    {
      return nil
    }
  }
}
