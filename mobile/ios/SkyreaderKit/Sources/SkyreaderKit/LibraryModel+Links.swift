import Foundation

/// Saving a page that a text links to. Its address is kept as the browser spells it.
extension LibraryModel {
  /// The save of a page, if there is one.
  public func save(of address: String) -> Save? {
    guard let key = pageKey(address) else { return nil }
    return savedAs[key].flatMap { library.saves[$0] }
      ?? library.saves.values.first { $0.url == address || pageKey($0.url) == key }
  }

  /// Saves the page a link in `source` goes to, now or when there's a connection. False if
  /// the phone couldn't keep it until then.
  public func save(_ address: String, called text: String, from source: Save) -> Bool {
    save(address, called: text, from: (source.url, source.displayTitle))
  }

  /// From a text that isn't saved itself.
  public func save(_ address: String, called text: String, from post: SitePost) -> Bool {
    save(address, called: text, from: (post.url ?? "", post.title))
  }

  /// One the reader typed or pasted, and its title if that's known.
  public func save(_ address: String, called title: String = "") -> Bool {
    save(address, called: title, from: ("", ""))
  }

  private func save(
    _ address: String, called text: String, from source: (url: String, title: String)
  ) -> Bool {
    guard let shared, var page = SharedPage(address, did: shared.did) else { return false }
    if !isWaiting(address) {
      // For a page that can't be read. As the web app has it: not "here", nor an address.
      if text.count >= 12, !text.contains(/^(https?:\/\/|www\.)/.ignoresCase()) {
        page.article.title = text
      }
      if !source.url.isEmpty { page.from = .init(url: source.url, title: source.title) }
      do { try shared.outbox.add(page) } catch { return false }
      notePostsComing()
    }
    Task { await sync() }
    return true
  }

  /// Whether it's to be saved, and hasn't been yet.
  public func isWaiting(_ address: String) -> Bool {
    guard let shared, let key = pageKey(address) else { return false }
    return shared.outbox.pages(for: shared.did).contains { pageKey($0.url) == key }
  }
}

extension URL {
  /// From an address as a browser spells it, which leaves a few characters as they are that
  /// a `URL` won't have. Given one, `URL` escapes the rest of it a second time.
  public static func ofLink(_ link: String) -> URL? {
    let start = link.range(of: "://")?.upperBound ?? link.startIndex
    let path = link[start...].firstIndex { "/?#".contains($0) } ?? link.endIndex
    let escaped = link[path...].unicodeScalars.map { scalar in
      "|[]{}^`\"<>\\ ".unicodeScalars.contains(scalar)
        ? "%" + String(scalar.value, radix: 16, uppercase: true) : String(scalar)
    }
    return URL(string: link[..<path] + escaped.joined())
  }
}

/// Those that say where a link was shared, not what it's to.
private let tracking: Set = [
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_name",
  "utm_reader", "ref", "ref_src", "ref_url", "source", "fbclid", "gclid", "dclid", "msclkid",
  "mc_cid", "mc_eid", "igshid", "igsh", "si", "spm", "cmpid", "_hsenc", "_hsmi", "vero_id",
  "oly_anon_id", "oly_enc_id",
]

/// The same for two addresses of one page, as the web app tells them: a change to one is a
/// change to both (`frontend/src/lib/utils/urlKey.ts`).
func pageKey(_ address: String) -> String? {
  guard let url = URL.ofLink(address),
    var parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
    let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
    let host = parts.host?.lowercased()
  else { return nil }
  parts.scheme = scheme
  parts.host = host
  parts.fragment = nil
  parts.port = nil
  let isSubstack = host == "substack.com" || host.hasSuffix(".substack.com")
  let kept = (parts.percentEncodedQueryItems ?? []).filter { item in
    let name = item.name.lowercased()
    return !tracking.contains(name) && !(name == "r" && isSubstack)
  }
  parts.percentEncodedQueryItems = kept.isEmpty ? nil : kept.sorted { $0.name < $1.name }
  if parts.percentEncodedPath.hasSuffix("/") { parts.percentEncodedPath.removeLast() }
  return parts.string
}
