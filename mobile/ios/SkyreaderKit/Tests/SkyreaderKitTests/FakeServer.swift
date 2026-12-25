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
  /// Runs once the next request to this path has been answered, before the phone hears. If
  /// it throws, the phone never does.
  var afterAnswering: (path: String, run: @Sendable () async throws -> Void)?
  var isOffline = false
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
      return (200, try answer(request))
    }
    if let after = afterAnswering, request.url!.path == after.path {
      afterAnswering = nil
      try await after.run()
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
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
          collections: cursor == nil ? Array(library.collections.values) : [],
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
