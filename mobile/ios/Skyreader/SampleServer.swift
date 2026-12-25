#if DEBUG
  import Foundation
  import SkyreaderKit

  /// A small library with no server behind it, for the UI tests (`--sample-library`).
  struct SampleServer: HTTPTransport {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
      // The whole library once, and then there's no connection.
      guard request.url!.path == "/api/library/sync", request.url!.query == nil else {
        throw URLError(.notConnectedToInternet)
      }
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      return (Data(Self.library.utf8), response)
    }

    private static let library = """
      {
        "full": true, "cursor": "1.1", "more": false,
        "removedSaves": [], "removedCollections": [],
        "collections": [
          {"id": "3kshelfaaaaaa", "name": "Trees", "description": null, "position": 0,
           "pinned": false, "saves": ["3ksavebbbbbbb"]}
        ],
        "saves": [
          {"rkey": "3ksaveaaaaaaa", "url": "https://example.com/walking", "title": "Walking",
           "author": "Henry David Thoreau", "contentType": "article", "domain": "example.com",
           "wordCount": 12000, "savedAt": "2026-12-03T10:00:00.000Z", "shelved": false,
           "archivedAt": null, "tags": [], "readings": [], "highlights": [], "collections": [],
           "progress": {"paragraphIndex": 30, "totalParagraphs": 75, "lastReadAt": 1796000000000}},
          {"rkey": "3ksavebbbbbbb", "url": "https://example.com/bark", "contentType": "pdf",
           "title": "How bark heals: wound response in temperate broadleaved trees, and what it tells us about age",
           "author": "A. Forester", "domain": "example.com", "wordCount": 6400,
           "savedAt": "2026-12-02T10:00:00.000Z", "shelved": true, "archivedAt": null, "tags": [],
           "readings": [], "highlights": [], "collections": ["3kshelfaaaaaa"]},
          {"rkey": "3ksaveccccccc", "url": "https://example.com/salt", "contentType": "article",
           "title": "Salt &amp; light", "domain": "example.com", "wordCount": 900,
           "savedAt": "2026-12-01T10:00:00.000Z", "shelved": false, "archivedAt": 1796000000000,
           "tags": [], "readings": [], "highlights": [], "collections": []}
        ]
      }
      """
  }
#endif
