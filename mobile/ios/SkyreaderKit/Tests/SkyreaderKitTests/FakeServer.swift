import Foundation

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// A library that answers as the server does, as far as the phone can tell: every change is
/// a step in a list, and a cursor is a place in it.
final class FakeServer: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  private var library = Library()
  private var log: [String] = []
  private var done: Set<String> = []
  private(set) var requests: [URLRequest] = []
  private(set) var batches: [[Action]] = []
  /// Answers for the next requests, in place of the real ones.
  var next: [(Int, String)] = []
  /// Answers by method and path, such as "GET /api/recommends", before anything else is tried.
  var answers: [String: (Int, String)] = [:]
  /// Runs once the next request to this path has been answered, before the phone hears. If
  /// it throws, the phone never does.
  var afterAnswering: (path: String, run: @Sendable () async throws -> Void)?
  var isOffline = false
  /// What the server reads at an address; one without an entry it can't.
  var articles: [String: String] = [:]
  private(set) var posted: [[String: JSONValue]] = []
  /// What a file is answered, in place of being saved.
  var uploadAnswer: (Int, String)?
  /// What it says of a page it can't read.
  var refusedArticle = "{}"
  private(set) var uploads: [(name: String, bytes: Data)] = []
  /// Pictures Skyreader has, by the query that asks for them.
  var pictures: [String: String] = [:]
  /// Each save's text; one without an entry has none.
  var texts: [String: String] = [:]
  private(set) var textsAsked: [[String]] = []
  /// Saves whose text can't be had.
  var badTexts: Set<String> = []
  private(set) var marginNotesDeleted: [String] = []
  private(set) var marginNotes: [String: String] = [:]
  /// What taking a note off Margin answers.
  var marginStatus = 200
  var pageSize = 2

  func set(_ saves: Save...) {
    lock.withLock {
      for save in saves {
        library.saves[save.rkey] = save
        log.append(save.rkey)
      }
    }
  }

  func remove(_ rkey: String) {
    lock.withLock {
      library.saves[rkey] = nil
      log.append(rkey)
    }
  }

  func save(_ rkey: String) -> Save? { lock.withLock { library.saves[rkey] } }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (status, body) = try lock.withLock { () throws -> (Int, Data) in
      if isOffline { throw URLError(.notConnectedToInternet) }
      requests.append(request)
      if !next.isEmpty {
        let (status, body) = next.removeFirst()
        return (status, Data(body.utf8))
      }
      if let (status, body) = answers["\(request.httpMethod!) \(request.url!.path)"] {
        return (status, Data(body.utf8))
      }
      if request.url!.path.hasPrefix("/api/integrations/margin/notes/") {
        let rkey = request.url!.lastPathComponent
        if marginStatus == 200 {
          if let body = request.httpBody {
            struct Body: Decodable { var note: String? }
            marginNotes[rkey] = try JSONDecoder().decode(Body.self, from: body).note ?? ""
          } else {
            marginNotesDeleted.append(rkey)
          }
        }
        return (marginStatus, Data("{}".utf8))
      }
      if ["asset", "snapshot-image"].contains(request.url!.lastPathComponent) {
        let picture = pictures[
          request.url!.query!.replacing("+", with: " ").removingPercentEncoding!]
        return (picture == nil ? 404 : 200, Data((picture ?? "").utf8))
      }
      if let (status, body) = uploadAnswer,
        ["/api/saved/pdf", "/api/saved/epub"].contains(request.url!.path)
      {
        return (status, Data(body.utf8))
      }
      if request.url!.path == "/api/extract" {
        let url = try JSONDecoder().decode([String: String].self, from: request.httpBody!)["url"]!
        return articles[url].map { (200, Data($0.utf8)) } ?? (502, Data(refusedArticle.utf8))
      }
      return (200, try answer(request))
    }
    if let after = afterAnswering, request.url!.path == after.path {
      afterAnswering = nil
      try await after.run()
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: nil,
      headerFields: [
        "Content-Type": request.url!.path.hasPrefix("/api/saved/")
          ? "image/png" : "application/json"
      ])!
    return (body, response)
  }

  private func answer(_ request: URLRequest) throws -> Data {
    switch request.url!.path {
    case "/api/library/sync":
      let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems
      let cursor = items?.first { $0.name == "cursor" }?.value.flatMap(Int.init)
      let from = cursor ?? 0
      let to = min(log.count, from + pageSize)
      let changed = Set(log[from..<to])
      return try JSONEncoder().encode(
        LibraryPage(
          full: cursor == nil, saves: changed.compactMap { library.saves[$0] },
          // All of them, whether or not they changed.
          collections: Array(library.collections.values),
          removedSaves: changed.filter { library.saves[$0] == nil }, removedCollections: [],
          cursor: String(to), more: to < log.count))
    case "/api/library/actions":
      struct Body: Decodable { var actions: [Action] }
      let actions = try JSONDecoder().decode(Body.self, from: request.httpBody!).actions
      batches.append(actions)
      let results = actions.map { action -> String in
        if done.contains(action.id) { return #"{"ok":true}"# }
        let before = library.saves
        guard library.apply(action) else { return #"{"ok":false,"error":"No such save"}"# }
        done.insert(action.id)
        log += Set(before.keys).union(library.saves.keys)
          .filter { before[$0] != library.saves[$0] }
        return #"{"ok":true}"#
      }
      return Data(#"{"results":[\#(results.joined(separator: ","))]}"#.utf8)
    case "/api/saved/bodies":
      struct Body: Decodable { var rkeys: [String] }
      let rkeys = try JSONDecoder().decode(Body.self, from: request.httpBody!).rkeys
      textsAsked.append(rkeys)
      if !badTexts.isDisjoint(with: rkeys) { return Data("{".utf8) }
      let bodies = rkeys.filter { library.saves[$0] != nil }.map { ($0, texts[$0]) }
      return try JSONEncoder().encode(["bodies": Dictionary(uniqueKeysWithValues: bodies)])
    case "/api/saved/pdf", "/api/saved/epub":
      let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems!
      let rkey = items.first { $0.name == "rkey" }!.value!
      uploads.append((items.first { $0.name == "name" }!.value!, request.httpBody!))
      library.saves[rkey] = .sample(rkey, title: "From the file")
      log.append(rkey)
      return Data(#"{"rkey":"\#(rkey)"}"#.utf8)
    case "/api/saved":
      let body = try JSONDecoder().decode([String: JSONValue].self, from: request.httpBody!)
      posted.append(body)
      let rkey = body["rkey"]!.string!
      let isNew = library.saves[rkey] == nil
      library.saves[rkey] = .sample(rkey, title: body["title"]?.string ?? "")
      library.saves[rkey]!.url = body["url"]!.string!
      log.append(rkey)
      return Data(#"{"updated":\#(!isNew)}"#.utf8)
    default: throw URLError(.badURL)
    }
  }
}

extension Save {
  static func sample(_ rkey: String, title: String = "A title", savedAt: String = "2026-01-01")
    -> Save
  {
    Save(
      rkey: rkey, url: "https://example.com/\(rkey)", title: title, contentType: "article",
      savedAt: savedAt, shelved: false, tags: [], readings: [], highlights: [], collections: [])
  }
}
