import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Sends one request. `URLSession` in the app, a stand-in for the server in tests.
public protocol HTTPTransport: Sendable {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

extension URLSession: HTTPTransport {
  public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (data, response) = try await data(for: request)
    guard let response = response as? HTTPURLResponse else { throw SkyreaderError.unreadable }
    return (data, response)
  }
}

public enum SkyreaderError: Error, Equatable, Sendable {
  /// The session is over: the reader has to sign in again.
  case signedOut
  /// `message` is the server's own.
  case http(status: Int, message: String?)
  /// It won't have a file, and says why to the reader.
  case fileRefused(String)
  /// The page was, as this save.
  case alreadySaved(rkey: String)
  /// The page's site turns away anything that isn't a reader's own browser.
  case blocked
  /// An answer the app can't read.
  case unreadable
}

/// Talks to the backend, as the reader whose session it has.
public struct SkyreaderClient: Sendable {
  public var baseURL: URL
  /// One for all its copies: when the reader signs in again for a permission, whatever is under
  /// way goes on with the new one.
  public var sessionID: String? {
    get { session.id }
    nonmutating set { session.id = newValue }
  }
  private let session: SessionID
  private let transport: any HTTPTransport
  let wait: @Sendable (Duration) async throws -> Void

  public init(
    baseURL: URL, sessionID: String? = nil, transport: any HTTPTransport = SkyreaderClient.uncached,
    wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) {
    self.baseURL = baseURL
    session = SessionID(sessionID)
    self.transport = transport
    self.wait = wait
  }

  /// Leaves nothing behind on the disk: signing out has to take the library with it.
  public static let uncached: URLSession = {
    let configuration = URLSessionConfiguration.default
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration)
  }()

  func get<T: Decodable>(_ path: String, _ query: [String: String] = [:]) async throws -> T {
    try await decode(send("GET", path, query, body: nil))
  }

  func post<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
    try await decode(send("POST", path, [:], body: JSONEncoder().encode(body)))
  }

  func decode<T: Decodable>(_ data: Data) throws -> T {
    do {
      return try JSONDecoder().decode(T.self, from: data)
    } catch {
      throw SkyreaderError.unreadable
    }
  }

  /// `isOnce` for what mustn't be done twice, when it may have been done though it failed.
  @discardableResult
  func send(
    _ method: String, _ path: String, _ query: [String: String] = [:], body: Data?,
    type: String = "application/json", isOnce: Bool = false
  ) async throws -> Data {
    try await answer(method, path, query, body: body, type: type, isOnce: isOnce).0
  }

  /// `type` is what the file is. It's too much to send in vain, so it's sent once.
  func post(
    file: Data, type: String, to path: String, _ query: [String: String]
  ) async throws {
    _ = try await answer("POST", path, query, body: file, type: type, isOnce: true, isFile: true)
  }

  /// `isAhead` of being read: then not over a connection the reader pays for.
  func picture(_ path: String, _ query: [String: String], isAhead: Bool) async throws -> Picture? {
    let (data, response) = try await answer("GET", path, query, body: nil, isAhead: isAhead)
    return Picture(data, response)
  }

  private func answer(
    _ method: String, _ path: String, _ query: [String: String], body: Data?,
    type: String = "application/json", isAhead: Bool = false, isOnce: Bool = false,
    isFile: Bool = false
  ) async throws -> (Data, HTTPURLResponse) {
    var components = URLComponents(
      url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
    if !query.isEmpty {
      components.queryItems = query.sorted { $0.key < $1.key }.map(URLQueryItem.init)
      // Left alone by URLComponents, and a space to the server.
      components.percentEncodedQuery = components.percentEncodedQuery?.replacing("+", with: "%2B")
    }
    var request = URLRequest(url: components.url!)
    request.httpMethod = method
    if isAhead { request.waitForFreeConnection() }
    // The session is in the header; a cookie would only be a second one, out of date.
    request.httpShouldHandleCookies = false
    var session = sessionID
    func signIn() {
      if let session { request.setValue("Bearer \(session)", forHTTPHeaderField: "Authorization") }
    }
    signIn()
    if let body {
      request.setValue(type, forHTTPHeaderField: "Content-Type")
      request.httpBody = body
      // It's read before there's an answer, and a long one takes a while.
      if isFile { request.timeoutInterval = 300 }
    }

    var delay = Duration.milliseconds(400)
    for attempt in 0... {
      let (data, response) = try await transport.send(request)
      switch response.statusCode {
      case 200..<300: return (data, response)
      // The session it was sent with has been replaced.
      case 401 where sessionID != session:
        session = sessionID
        signIn()
      case 401: throw SkyreaderError.signedOut
      // The server is refreshing the reader's tokens. They're still signed in.
      // `isOnce` waits for this alone, which comes before the request is read.
      case 503
      where attempt < 4
        && (isOnce
          ? errorBody(data)?.error == "session_refresh_pending"
          : errorBody(data)?.retryable == true):
        try await wait(delay)
        delay *= 2
      case let status:
        let body = errorBody(data)
        if status == 409, let rkey = body?.rkey { throw SkyreaderError.alreadySaved(rkey: rkey) }
        if isFile, (400..<500).contains(status), status != 429,
          body?.error != "scope_upgrade_required",
          let reason = body?.message
        {
          throw SkyreaderError.fileRefused(reason)
        }
        if body?.blocked == true { throw SkyreaderError.blocked }
        let message = body?.error
        throw SkyreaderError.http(status: status, message: message)
      }
    }
    throw SkyreaderError.unreadable
  }

  private func errorBody(_ data: Data) -> ErrorBody? {
    try? JSONDecoder().decode(ErrorBody.self, from: data)
  }
}

private final class SessionID: @unchecked Sendable {
  private let lock = NSLock()
  private var value: String?

  init(_ value: String?) { self.value = value }

  var id: String? {
    get { lock.withLock { value } }
    set { lock.withLock { value = newValue } }
  }
}

private struct ErrorBody: Decodable {
  var error, rkey, message: String?
  /// Worth asking again at once. Not when it's something else that's down.
  var retryable: Bool?
  var blocked: Bool?
}

// MARK: Signing in (backend/src/routes/native-auth.ts)

/// The signed-in reader.
public struct Account: Codable, Hashable, Sendable {
  public var did: String
  public var handle: String
  public var displayName: String?
  public var avatarUrl: String?

  public init(did: String, handle: String, displayName: String? = nil, avatarUrl: String? = nil) {
    self.did = did
    self.handle = handle
    self.displayName = displayName
    self.avatarUrl = avatarUrl
  }
}

/// What a sign-in comes back with, on `skyreader://auth/callback`.
public enum SignInCallback: Equatable, Sendable {
  case code(String)
  /// Such as `access_denied`, or a sentence.
  case failed(String)

  public static let scheme = "skyreader"

  public init?(_ url: URL) {
    guard url.scheme == Self.scheme,
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
    else { return nil }
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
    if let code = value("code"), !code.isEmpty {
      self = .code(code)
    } else if let error = value("error") {
      self = .failed(error)
    } else {
      return nil
    }
  }
}

extension SkyreaderClient {
  /// The page to sign in on. `challenge` is the SHA-256 (base64url) of a secret the app
  /// keeps until `session(for:verifier:)`. `features` are permissions to ask for on top of
  /// what every reader gives (`ScopeFeature` in `backend/src/config/scopes.ts`).
  public func signInURL(
    handle: String, challenge: String, features: [String] = []
  ) async throws -> URL {
    struct Answer: Decodable { var authUrl: URL }
    var query = ["handle": handle, "native_challenge": challenge]
    if !features.isEmpty { query["features"] = features.joined(separator: ",") }
    let answer: Answer = try await get("/api/auth/login", query)
    return answer.authUrl
  }

  /// Trades the callback's code for a session's id.
  public func session(for code: String, verifier: String) async throws -> String {
    struct Answer: Decodable { var sessionId: String }
    let answer: Answer = try await post(
      "/api/auth/native/exchange", ["code": code, "verifier": verifier])
    return answer.sessionId
  }

  public func account() async throws -> Account { try await get("/api/auth/me") }

  public func signOut() async throws { try await send("POST", "/api/auth/logout", body: nil) }

  /// Everything Skyreader's servers keep for the reader (backend/src/routes/account.ts). They're
  /// signed out everywhere when it answers, and the rest goes over the next few minutes.
  public func deleteAccount() async throws {
    try await send(
      "POST", "/api/account/delete", body: JSONEncoder().encode(["confirm": "DELETE"]))
  }

  /// Why an account wasn't deleted: a paid plan couldn't be ended.
  public static let billingFailed = "billing_failed"
  /// Or it was, and then the rest failed. Asked again, the server no longer knows to say so.
  public static let planEnded = "plan_ended"
}

// MARK: The library (backend/src/routes/library.ts)

public struct ActionResult: Decodable, Equatable, Sendable {
  public var ok: Bool
  /// Why it was turned down for good.
  public var error: String?
}

extension SkyreaderClient {
  /// The whole library without a cursor, then what changed.
  func library(since cursor: String?) async throws -> LibraryPage {
    try await get("/api/library/sync", cursor.map { ["cursor": $0] } ?? [:])
  }

  /// The text of each save, as HTML; nil for one that has none. `extracting`, for one save the
  /// reader is opening: its page is fetched now if it was imported without its text.
  func texts(of rkeys: [String], extracting: Bool = false) async throws -> [String: String?] {
    struct Body: Encodable {
      var rkeys: [String]
      var extract: Bool
    }
    struct Answer: Decodable { var bodies: [String: String?] }
    let answer: Answer = try await post(
      "/api/saved/bodies", Body(rkeys: rkeys, extract: extracting))
    return answer.bodies
  }

  /// Takes a highlight's public copy off Margin. Fine if it's already gone.
  func deleteMarginNote(_ rkey: String) async throws {
    try await send("DELETE", "/api/integrations/margin/notes/\(rkey)", body: nil)
  }

  /// Gives a highlight's public copy on Margin its new note. Fine if the copy is gone.
  func updateMarginNote(_ rkey: String, _ highlight: MarginNote) async throws {
    do {
      try await send(
        "PUT", "/api/integrations/margin/notes/\(rkey)", body: JSONEncoder().encode(highlight))
    } catch SkyreaderError.http(status: 404, _) {}
  }

  /// One result for each. If this throws, none is settled: send them all again.
  func send(_ actions: [Action], now: Date) async throws -> [ActionResult] {
    struct Body: Encodable {
      var actions: [Action]
      /// The phone's clock, which the actions' times are by.
      var now: Milliseconds
    }
    struct Answer: Decodable { var results: [ActionResult] }
    let answer: Answer = try await post(
      "/api/library/actions", Body(actions: actions, now: now.milliseconds))
    guard answer.results.count == actions.count else { throw SkyreaderError.unreadable }
    return answer.results
  }
}

/// A highlight as the Margin routes take it (`MarginNoteBody` in
/// `backend/src/routes/integrations.ts`).
struct MarginNote: Encodable {
  var source: String
  var title: String?
  var exact: String
  var prefix: String?
  var suffix: String?
  var note: String?

  /// Nil for one that has no page to be on.
  init?(_ highlight: JSONValue, in save: Save) {
    source = highlight["sourceUrl"]?.string ?? save.url
    guard !source.isEmpty, let exact = highlight["selector"]?["exact"]?.string else { return nil }
    self.exact = exact
    title = (highlight["sourceTitle"]?.string ?? save.title)?.decodingEntities
    prefix = highlight["selector"]?["prefix"]?.string
    suffix = highlight["selector"]?["suffix"]?.string
    note = highlight["note"]?.string
  }
}
