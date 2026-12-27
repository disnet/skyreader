import Foundation

/// Search looks in two places: the phone, at once and without a connection, and then the server
/// (a Supporter's), which also has the texts of the archive that were never opened here.
extension LibraryModel {
  /// By what's on the phone.
  public func search(_ text: String) async -> LocalFinds {
    guard let query = SearchQuery(text) else { return LocalFinds() }
    return (try? await phoneSearch.find(query, in: library, store: store)) ?? LocalFinds()
  }

  /// By the server, best first, and whether it had read everything. Nil if it can't be asked:
  /// there's no connection, or it isn't in the reader's plan.
  public func searchServer(_ text: String) async -> (hits: [SearchHit], isWhole: Bool)? {
    guard SearchQuery(text) != nil else { return nil }
    var finds: [ServerFind] = []
    var isWhole = true
    // Many of the best may be on the phone already.
    for _ in 0..<4 {
      guard
        let page = try? await client.search(SearchQuery.forServer(text), after: finds.count)
      else { return nil }
      finds += page.results
      isWhole = !page.index.building
      if page.results.isEmpty || finds.count >= page.total { break }
    }
    let posts = savedPosts.ids
    var pages: [String: String] = [:]
    for save in library.saves.values { pages[save.url] = save.rkey }
    var seen: Set<String> = []
    let hits = finds.compactMap { find -> SearchHit? in
      // It's filed under the post it's of, or its record, whose last part is the rkey.
      let own = find.itemKey.split(whereSeparator: { "/:".contains($0) }).last.map(String.init)
      guard
        let rkey = posts[find.itemKey] ?? own.flatMap({ library.saves[$0]?.rkey })
          ?? find.url.flatMap({ pages[$0] }), seen.insert(rkey).inserted
      else { return nil }
      return SearchHit(
        rkey: rkey,
        passage: find.snippet.isEmpty ? nil : SearchPassage(source: .text, runs: find.snippet))
    }
    return (hits, isWhole)
  }

  /// Whether some saves have a text that isn't here to be searched.
  public var hasTextsElsewhere: Bool {
    library.saves.values.contains { textVersions[$0.rkey] == nil }
  }

  /// Readies the texts that have come since the last time. True if there were any.
  @discardableResult
  public func prepareSearch() async -> Bool {
    if let preparingSearch { return await preparingSearch.value }
    let store = store
    let task = Task.detached(priority: .utility) {
      let waiting = (try? store.unpreparedTexts()) ?? []
      for rkey in waiting where !Task.isCancelled { try? store.prepareText(of: rkey) }
      return !waiting.isEmpty
    }
    preparingSearch = task
    defer { preparingSearch = nil }
    return await task.value
  }
}

/// An answer of `GET /api/search` (`backend/src/routes/search.ts`).
struct ServerFinds: Decodable {
  struct Index: Decodable {
    /// It hasn't read everything yet.
    var building: Bool
  }
  var results: [ServerFind]
  var total: Int
  var index: Index
}

struct ServerFind: Decodable {
  var itemKey: String
  var url: String?
  var snippet: [SearchPassage.Run]
}

extension SkyreaderClient {
  /// Only what's saved: what was read in Feeds alone isn't in the Library.
  func search(_ text: String, after count: Int) async throws -> ServerFinds {
    try await get(
      "/api/search", ["q": text, "kind": "saved", "limit": "50", "offset": String(count)])
  }
}
