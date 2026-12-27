import Foundation

/// Search looks in two places: the phone, at once and without a connection, and then the server
/// (a Supporter's), which also has the texts of the archive that were never opened here.
extension LibraryModel {
  /// By what's on the phone.
  public func search(_ text: String) async -> [SearchHit] {
    guard let query = SearchQuery(text) else { return [] }
    let (store, library) = (store, library)
    return await Task.detached {
      library.hits(query, inTexts: (try? store.find(query)) ?? [:])
    }.value
  }

  /// By the server, best first. Nil if it can't be asked: there's no connection, or it isn't
  /// in the reader's plan.
  public func searchServer(_ text: String) async -> [SearchHit]? {
    // What was read in Feeds and not saved isn't in the Library.
    guard SearchQuery(text) != nil,
      let finds = try? await client.search(SearchQuery.forServer(text))
    else { return nil }
    let posts = savedPosts.ids
    var pages: [String: String] = [:]
    for save in library.saves.values { pages[save.url] = save.rkey }
    var seen: Set<String> = []
    return finds.compactMap { find in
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
  }

  /// Whether some saves have a text that isn't here to be searched.
  public var hasTextsElsewhere: Bool {
    library.saves.values.contains { !$0.wantsText && textVersions[$0.rkey] == nil }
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

/// One of the results of `GET /api/search` (`backend/src/routes/search.ts`).
struct ServerFind: Decodable {
  var itemKey: String
  var url: String?
  var snippet: [SearchPassage.Run]
}

extension SkyreaderClient {
  func search(_ text: String) async throws -> [ServerFind] {
    struct Answer: Decodable { var results: [ServerFind] }
    let answer: Answer = try await get(
      "/api/search", ["q": text, "kind": "saved", "limit": "50"])
    return answer.results
  }
}
