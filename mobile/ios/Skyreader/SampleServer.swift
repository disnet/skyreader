#if DEBUG
  import Foundation
  import SkyreaderKit
  import UIKit

  /// A small library with no server behind it, for the UI tests (`--sample-library`).
  struct SampleServer: HTTPTransport {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
      // The whole library and its texts once, and then there's no connection.
      let answer: Data
      var type = "application/json"
      switch (request.url!.path, request.url!.query) {
      case ("/api/library/sync", nil): answer = Data(Self.library.utf8)
      case ("/api/saved/bodies", _)
      where !String(decoding: request.httpBody!, as: UTF8.self).contains("3ksaveccccccc"):
        answer = try JSONEncoder().encode([
          "bodies": ["3ksaveaaaaaaa": Self.walking, "3ksavebbbbbbb": Self.bark]
        ])
      case ("/api/saved/3ksavebbbbbbb/asset", _):
        let size = CGSize(width: 600, height: 400)
        answer = UIGraphicsImageRenderer(size: size).pngData { context in
          UIColor.systemBrown.setFill()
          context.fill(CGRect(origin: .zero, size: size))
          UIColor.systemOrange.setFill()
          context.cgContext.fillEllipse(in: CGRect(x: 150, y: 50, width: 300, height: 300))
        }
        type = "image/png"
      default: throw URLError(.notConnectedToInternet)
      }
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil,
        headerFields: ["Content-Type": type])!
      return (answer, response)
    }

    /// Long enough to have pages, and the same words on each.
    private static let walking = String(
      repeating: """
        <p>I wish to speak a word for Nature, for absolute Freedom and Wildness, as contrasted \
        with a Freedom and Culture merely civil, to regard man as an inhabitant, or a part and \
        parcel of Nature, rather than a member of society.</p>
        <p>I have met with but one or two persons in the course of my life who understood the art \
        of Walking, that is, of taking walks, who had a genius, so to speak, for sauntering.</p>

        """, count: 40)
    private static let bark = """
      <p>Bark grows over a wound from its edges.</p><img data-epub-src="rings.png" alt="Rings">
      """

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
           "progress": null},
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
