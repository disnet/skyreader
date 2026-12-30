import Foundation

/// What's typed or pasted into Find, or into Add to Skyreader: a page to read, somewhere to
/// follow, or only words. It goes by the address alone, by the web app's rules
/// (`frontend/src/lib/utils/addInput.ts`), so a wrong guess is possible, and either can be saved
/// or followed.
public enum AddInput: Hashable, Sendable {
  case empty, words
  /// One page. `by`: who posted it, where the site isn't what there is to follow.
  case link(String, by: String? = nil)
  /// A whole site, a channel or a feed.
  case site(String)
  /// An account, by handle or DID.
  case person(String)

  public init(_ text: String) {
    let text = text.trimmed
    if text.isEmpty {
      self = .empty
    } else if text.wholeMatch(of: /did:(plc|web):\S+/) != nil {
      self = .person(text)
    } else if text.hasPrefix("@") {
      let id = String(text.dropFirst())
      // Anything more than a name could be an address of something else.
      let isHandle = SharedPage.address(in: id) != nil && !id.contains(/[\/?#:]/)
      self = isHandle ? .person(id) : .words
    } else if text.wholeMatch(of: /[^\s\/?#:@]+\.bsky\.social/.ignoresCase()) != nil {
      self = .person(text)
    } else if let address = SharedPage.address(in: text) {
      self = Self.at(address)
    } else {
      self = .words
    }
  }

  private static func at(_ address: String) -> AddInput {
    let host = host(of: address)
    let rest = address[(address.range(of: "://")?.upperBound ?? address.startIndex)...]
      .drop { !"/?#".contains($0) }
    let path = String(rest.prefix { !"?#".contains($0) })
    if host == "bsky.app",
      let profile = path.replacing(/%3A/.ignoresCase(), with: ":")
        .wholeMatch(of: /\/profile\/([^\/]+)(\/post\/[^\/]+)?\/?/)
    {
      let id = String(profile.1)
      return profile.2 == nil ? .person(id) : .link(address, by: id)
    }
    let isWhole = ["", "/"].contains(path) && !rest.contains("?")
    let isFeed =
      path.contains(/(\/(feed|rss|atom)\/?|\/feed\.json|\.(rss|atom|rdf|xml))$/.ignoresCase())
      || host.contains(/^(feeds?|rss)\./)
    // A writer's own page: medium.com/@ada, mastodon.social/@ada.
    let isWriter = path.wholeMatch(of: /\/@[^\/]+\/?/) != nil
    let isChannel =
      ["youtube.com", "m.youtube.com"].contains(host)
      && path.contains(/^\/(@|channel\/|c\/|user\/|playlist$)/)
    return isWhole || isFeed || isWriter || isChannel ? .site(address) : .link(address)
  }

  /// As it's shown, without its "www.".
  public static func host(of address: String) -> String {
    let start = address.range(of: "://")?.upperBound ?? address.startIndex
    let name = address[start...].prefix { !"/?#".contains($0) }
    let host = (name.split(separator: "@").last ?? name).prefix { $0 != ":" }
    return host.lowercased().replacing(/^www\./, with: "")
  }

  /// Where to look for what can be followed: a person may have a site of their own, and has their
  /// posts on Bluesky.
  public var places: [String] {
    switch self {
    case .empty, .words: []
    case .site(let address), .link(let address, by: nil): [address]
    case .person(let id), .link(_, by: let id?):
      (id.hasPrefix("did:") || id.lowercased().hasSuffix(".bsky.social") ? [] : ["https://" + id])
        + ["https://bsky.app/profile/" + id]
    }
  }
}

extension LibraryModel {
  /// What's on a page, before it's saved. Nil if Skyreader can't read it; the link can still be
  /// saved. Throws when that isn't known.
  public func look(at address: String) async throws -> SharedPage.Article? {
    do {
      guard let page = try await client.read(address), page.isReadable else { return nil }
      return page
    } catch SkyreaderError.signedOut {
      onSignedOut?()
      throw SkyreaderError.signedOut
    }
  }
}
