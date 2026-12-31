import Foundation

// Finding a site to follow, as `GET /api/sites/find` answers it
// (backend/src/services/site-finder.ts).

/// What can be followed at an address.
public struct FoundSite: Codable, Hashable, Identifiable, Sendable {
  public struct Post: Codable, Hashable, Sendable {
    public var title: String
    public var publishedAt: Milliseconds?
  }

  public var kind: Site.Kind
  /// A feed's address, or a publication's uri.
  public var source: String
  /// A publication's writer.
  public var author: String?
  public var title: String
  public var siteUrl: String?
  public var icon: String?
  /// The subscription's, if the reader followed it when it was found.
  public var rkey: String?
  /// Its latest few.
  public var posts: [Post]

  public var id: String { source }
}

/// One known by its name. What can be followed there is found with its address.
public struct NamedSite: Codable, Hashable, Identifiable, Sendable {
  public var title: String
  public var siteUrl: String
  public var icon: String?

  public var id: String { siteUrl }
}

public struct FoundSites: Codable, Equatable, Sendable {
  public var found: [FoundSite]
  public var named: [NamedSite]

  public init(found: [FoundSite], named: [NamedSite] = []) {
    self.found = found
    self.named = named
  }
}

/// To be said to the reader.
public struct FeedsTrouble: LocalizedError, Equatable {
  public var message: String
  public var errorDescription: String? { message }
}

extension SkyreaderClient {
  func find(_ query: String) async throws -> FoundSites {
    try await get("/api/sites/find", ["q": query])
  }

  /// Answers with the subscription's rkey, which is another when it was followed already.
  func follow(_ site: FoundSite) async throws -> String {
    // Whether it's kept off a public feed list is left to the server, which does that for one
    // that looks like the reader's own.
    struct Body: Encodable {
      var rkey, feedUrl, title: String
      var siteUrl, sourceType, subjectDid, customIconUrl: String?
    }
    struct Answer: Decodable { var rkey: String }
    let isDocument = site.kind == .document
    let answer: Answer = try await post(
      "/api/subscriptions",
      Body(
        rkey: SharedPage.newRkey(), feedUrl: site.source, title: site.title,
        siteUrl: site.siteUrl, sourceType: isDocument ? "atproto.documents" : nil,
        subjectDid: site.author, customIconUrl: site.icon))
    return answer.rkey
  }
}
