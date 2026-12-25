import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The pictures a list shows beside its saves. Nil when there's none, and the app draws one.
extension LibraryModel {
  /// The icon of the site it's from, as the web app shows it.
  public func icon(of save: Save) async -> Picture? {
    guard let url = URL(string: save.url), ["http", "https"].contains(url.scheme?.lowercased()),
      let host = url.host?.lowercased()
    else { return nil }
    return await art("icon:" + host) { [store] in
      let kept = await Task.detached { try? store.picture(host, in: LibraryStore.icons) }.value
      if let kept { return kept }
      var icon = URLComponents(string: "https://www.google.com/s2/favicons")!
      icon.queryItems = [.init(name: "domain", value: host), .init(name: "sz", value: "64")]
      guard let picture = try await self.fetchLive(icon.url!, isAhead: false) else { return nil }
      _ = await Task.detached { try? store.keep(picture, host, in: LibraryStore.icons) }.value
      return picture
    }
  }

  /// Whether there's a cover to leave room for: one it names, or a book's own, until it turns
  /// out that it can't be had.
  public func mayHaveCover(_ save: Save) -> Bool {
    coverKey(of: save).map { !missingArt.contains($0) } ?? false
  }

  private func coverKey(of save: Save) -> String? {
    if let url = save.imageURL { return save.rkey + " " + url.absoluteString }
    return save.kind == .book ? save.rkey : nil
  }

  /// Its own picture, or a book's cover.
  public func cover(of save: Save) async -> Picture? {
    guard let key = coverKey(of: save) else { return nil }
    return await art(key) { [store] in
      if let url = save.imageURL { return try await self.keptOrFetched(.web(url), in: save.rkey) }
      // On a new phone the list is there before the texts are.
      if self.textVersions[save.rkey] == nil, await self.text(of: save) == .unreachable {
        throw URLError(.notConnectedToInternet)
      }
      let start = await Task.detached { try? store.text(of: save.rkey, limit: 4000) }.value
      guard let path = start.flatMap(PictureSource.coverPath) else { return nil }
      return try await self.keptOrFetched(.book(path), in: save.rkey)
    }
  }

  /// Fetches each once, however many rows ask, and not again if it can't be had.
  private func art(
    _ key: String, _ fetch: @escaping () async throws -> Picture?
  ) async -> Picture? {
    if missingArt.contains(key) { return nil }
    if let fetching = fetchingArt[key] { return await fetching.value }
    let task = Task { () -> Picture? in
      do {
        let picture = try await fetch()
        if picture == nil { missingArt.insert(key) }
        return picture
      } catch {
        isArtWaiting = true
        return nil
      }
    }
    fetchingArt[key] = task
    let picture = await task.value
    fetchingArt[key] = nil
    return picture
  }
}

extension Save {
  fileprivate var imageURL: URL? {
    image.flatMap(URL.init).flatMap {
      ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil
    }
  }
}

extension PictureSource {
  /// The picture a book opens with, when its first section is only that (the web app's
  /// `epubCoverPath`).
  static func coverPath(in html: String) -> String? {
    guard let section = html.firstMatch(of: /^\s*<section\b[^>]*>((?s:.*?))<\/section>/)?.1,
      let path = section.firstMatch(of: /<img\b[^>]*\sdata-epub-src="([^"]*)"/)?.1,
      section.replacing(/<[^>]*>/, with: "").allSatisfy(\.isWhitespace)
    else { return nil }
    let decoded = String(path).decodingEntities
    return decoded.isEmpty ? nil : decoded
  }
}
