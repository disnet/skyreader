import Foundation

/// Saving a page that a text links to.
extension LibraryModel {
  /// The save of a page, if there is one.
  public func save(of url: URL) -> Save? {
    guard let key = url.pageKey else { return nil }
    return library.saves.values.first { save in
      save.url == url.absoluteString || URL(string: save.url)?.pageKey == key
    }
  }

  /// Saves the page a link in `source` goes to, now or when there's a connection. False if
  /// the phone couldn't keep it until then.
  public func save(_ url: URL, called text: String, from source: Save) -> Bool {
    guard let shared, var page = SharedPage(url.absoluteString, did: shared.did) else {
      return false
    }
    let isWaiting = shared.outbox.pages(for: shared.did).contains {
      URL(string: $0.url)?.pageKey == url.pageKey
    }
    if !isWaiting {
      // For a page that can't be read. As the web app has it: not "here", nor an address.
      if text.count >= 12, !text.contains(/^(https?:\/\/|www\.)/.ignoresCase()) {
        page.article.title = text
      }
      if !source.url.isEmpty { page.from = .init(url: source.url, title: source.displayTitle) }
      do { try shared.outbox.add(page) } catch { return false }
    }
    Task { await sync() }
    return true
  }
}

extension URL {
  /// The same for two addresses of one page, much as the web app tells them (`urlKey.ts`):
  /// whatever follows a `#`, says where a link was shared, or is only a last slash.
  var pageKey: String? {
    guard var parts = URLComponents(url: self, resolvingAgainstBaseURL: true),
      let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
      let host = parts.host
    else { return nil }
    parts.scheme = scheme
    parts.host = host.lowercased()
    parts.fragment = nil
    parts.port = nil
    let kept = (parts.queryItems ?? []).filter { item in
      let name = item.name.lowercased()
      return !name.hasPrefix("utm_") && !["fbclid", "gclid"].contains(name)
    }
    parts.queryItems = kept.isEmpty ? nil : kept.sorted { $0.name < $1.name }
    if parts.path.hasSuffix("/") { parts.path.removeLast() }
    return parts.string
  }
}
