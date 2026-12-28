import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

public struct Picture: Sendable, Equatable {
  /// In bytes. A larger one isn't kept, or shown.
  static let limit = 20_000_000
  /// The type of what's kept among them but is a save's own file.
  static let pdf = "application/pdf"

  public var data: Data
  /// Such as `image/png`.
  public var type: String

  init(data: Data, type: String) {
    self.data = data
    self.type = type
  }

  /// Nil for an answer that isn't one.
  init?(_ data: Data, _ response: HTTPURLResponse) {
    guard (200..<300).contains(response.statusCode), !data.isEmpty, data.count <= Self.limit
    else { return nil }
    let named = response.mimeType?.lowercased() ?? ""
    guard let type = named.hasPrefix("image/") ? named : Self.type(of: data) else { return nil }
    self.init(data: data, type: type)
  }

  /// Some sites serve pictures as any old file.
  private static func type(of data: Data) -> String? {
    let start = Array(data.prefix(12))
    func has(_ text: String, at place: Int = 0) -> Bool {
      start.dropFirst(place).starts(with: text.utf8)
    }
    if start.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
    if start.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
    if has("GIF8") { return "image/gif" }
    if has("RIFF"), has("WEBP", at: 8) { return "image/webp" }
    if has("ftypavif", at: 4) { return "image/avif" }
    return nil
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
    let attribute = /\s(src|srcset|data-epub-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/.ignoresCase()
    func web(_ address: Substring?) -> PictureSource? {
      guard let address, let base = URL(string: save.url),
        let url = URL(string: String(address), relativeTo: base)?.absoluteURL,
        ["http", "https"].contains(url.scheme?.lowercased())
      else { return nil }
      return .web(url)
    }
    var seen: Set<PictureSource> = []
    return html.matches(of: tag).compactMap { img in
      var found: [String: String] = [:]
      for match in img.output.matches(of: attribute) {
        found[match.1.lowercased()] =
          String(match.2 ?? match.3 ?? "")
          .replacing(/&(?:amp|#0*38);/, with: "&").trimmed
      }
      let first = found["srcset"]?.split(whereSeparator: \.isWhitespace).first
      let source =
        found["data-epub-src"].map(PictureSource.book)
        ?? web(found["src"].map { $0[...] }) ?? web(first)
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

/// For pictures from anywhere: stops at one too large or too slow, before it fills the memory.
final class PictureSession: NSObject, HTTPTransport, URLSessionDataDelegate, @unchecked Sendable {
  static let shared = PictureSession()

  private struct Load {
    var data = Data()
    var continuation: CheckedContinuation<(Data, HTTPURLResponse), any Error>
  }

  private let lock = NSLock()
  private var loads: [Int: Load] = [:]
  private let limit: Int
  private var session: URLSession!

  init(limit: Int = Picture.limit, time: TimeInterval = 60) {
    self.limit = limit
    super.init()
    let configuration = URLSessionConfiguration.default
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.timeoutIntervalForResource = time
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let task = session.dataTask(with: request)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        lock.withLock { loads[task.taskIdentifier] = Load(continuation: continuation) }
        task.resume()
      }
    } onCancel: {
      task.cancel()
    }
  }

  private func finish(_ task: URLSessionTask, _ error: (any Error)?) {
    guard let load = lock.withLock({ loads.removeValue(forKey: task.taskIdentifier) }) else {
      return
    }
    if let error {
      load.continuation.resume(throwing: error)
    } else if let response = task.response as? HTTPURLResponse {
      load.continuation.resume(returning: (load.data, response))
    } else {
      load.continuation.resume(throwing: URLError(.badServerResponse))
    }
  }

  func urlSession(_: URLSession, dataTask task: URLSessionDataTask, didReceive data: Data) {
    let isTooLarge = lock.withLock {
      loads[task.taskIdentifier]?.data.append(data)
      guard let size = loads[task.taskIdentifier]?.data.count, size > limit else { return false }
      loads[task.taskIdentifier]?.data = Data()
      return true
    }
    guard isTooLarge else { return }
    // An answer, but with no picture in it.
    finish(task, nil)
    task.cancel()
  }

  func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
    finish(task, error)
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
    guard let picture = try? await fetchWaiting(source, in: rkey) else { return nil }
    _ = await keep(picture, source, in: rkey)
    return picture
  }

  /// Nil if it can't be had. Throws if that may only be for now.
  func fetchWaiting(_ source: PictureSource, in rkey: String) async throws -> Picture? {
    for attempt in 0..<5 {
      do {
        return try await fetch(source, in: rkey, isAhead: false)
      } catch SkyreaderError.http(status: 429, _) where attempt < 4 {
        // A book asks for all of its pictures at once, and some have to wait their turn.
        try await client.wait(.seconds(20))
      }
    }
    return nil
  }

  /// Texts, and then their pictures: what makes the library readable with no connection.
  public func fetchForOffline() async {
    await fetchTexts()
    await prepareSearch()
    await fetchPictures()
  }

  /// The reader has signed out: nothing more is fetched or kept.
  public func close() {
    fetchingTexts?.cancel()
    preparingSearch?.cancel()
    fetchingPictures?.cancel()
    sendingFiles?.cancel()
    store.closePictures()
  }

  /// Fetches the pictures of the texts that should be on the phone, over Wi-Fi only.
  func fetchPictures() async {
    guard isLoaded, hasSynced else { return }
    if let fetchingPictures { return await fetchingPictures.value }
    let task = Task {
      defer { fetchingPictures = nil }
      guard await fetchCovers() else { return }
      let store = store
      guard var pictured = await Task.detached(operation: { try? store.picturedVersions() }).value
      else { return }
      // Afresh each time: the library may have changed.
      while !Task.isCancelled,
        let save = toRead.first(where: {
          textVersions[$0.rkey] != nil && pictured[$0.rkey] != textVersions[$0.rkey]
        }), let version = textVersions[save.rkey]
      {
        let missing = await Task.detached {
          (try? store.text(of: save.rkey)).map { PictureSource.all(in: $0, of: save) }
            ?? []
            .filter { (try? store.hasPicture($0.address, in: save.rkey)) != true }
        }.value
        guard await fetchAll(missing, in: save.rkey) else { return }
        pictured[save.rkey] = version
        try? store.setPictured(save.rkey, version: version)
      }
    }
    fetchingPictures = task
    await task.value
  }

  /// False if it had to stop. Otherwise each is here, or can't be had.
  private func fetchAll(_ sources: [PictureSource], in rkey: String) async -> Bool {
    var left = sources[...]
    while !left.isEmpty {
      guard !Task.isCancelled, let size = try? store.picturesSize(), size < Self.picturesLimit
      else { return false }
      let some = left.prefix(Self.atOnce)
      left = left.dropFirst(Self.atOnce)
      let goesOn = await withTaskGroup(of: Bool.self) { group in
        for source in some {
          group.addTask {
            do {
              guard let picture = try await self.fetch(source, in: rkey, isAhead: true) else {
                return true
              }
              return await self.keep(picture, source, in: rkey)
            } catch {
              // Trouble with a picture's own site isn't thrown, so this is the connection's,
              // or Skyreader's: the next sync goes on from here.
              return false
            }
          }
        }
        var goesOn = true
        for await one in group where !one { goesOn = false }
        return goesOn
      }
      guard goesOn else { return false }
    }
    return true
  }

  func keep(_ picture: Picture, _ source: PictureSource, in rkey: String) async -> Bool {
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

  /// Nil if it can't be had, now or later.
  func fetch(
    _ source: PictureSource, in rkey: String, isAhead: Bool
  ) async throws -> Picture? {
    let path: String
    let query: [String: String]
    switch source {
    case .book(let picture):
      (path, query) = ("asset", ["path": picture])
    case .web(let url):
      if let live = try await fetchLive(url, isAhead: isAhead) { return live }
      // Skyreader may have kept a copy.
      (path, query) = ("snapshot-image", ["url": url.absoluteString])
    }
    if isAhead { try await waitForTurn() }
    do {
      return try await client.picture("/api/saved/\(rkey)/\(path)", query, isAhead: isAhead)
    } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429 {
      return nil
    }
  }

  /// Skyreader gives a reader 300 pictures a minute, and they may have a book open elsewhere.
  private func waitForTurn() async throws {
    let now = ContinuousClock.now
    let turn = max(now, nextPictureTurn)
    nextPictureTurn = turn + .milliseconds(300)
    if turn > now { try await client.wait(turn - now) }
  }

  /// Nil if its site doesn't give it, for whatever reason. Throws if there's no connection.
  func fetchLive(_ url: URL, isAhead: Bool) async throws -> Picture? {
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
      where ![.notConnectedToInternet, .dataNotAllowed, .cancelled].contains(error.code)
    {
      return nil
    }
  }
}
