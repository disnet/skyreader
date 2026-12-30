#if DEBUG
  import Foundation
  import SkyreaderKit
  import os
  import UIKit

  /// A small library with no server behind it, for the UI tests (`--sample-library`). With
  /// `--home` it has something for each part of Home, and with `--discussion` people who have
  /// linked to what's in it.
  struct SampleServer: HTTPTransport {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
      // The whole library and its texts once, and then there's no connection.
      let answer: Data
      var type = "application/json"
      var status = 200
      switch (request.url!.path, request.url!.query) {
      case ("/api/library/sync", nil): answer = Data(Self.library.utf8)
      // Nothing new. What was done is never taken, so it stays as the reader left it.
      case ("/api/library/sync", _):
        answer = Data(
          #"""
          {"full": false, "cursor": "1.1", "more": false, "saves": [], "collections": [],
           "removedSaves": [], "removedCollections": []}
          """#.utf8)
      case ("/api/saved/bodies", _)
      where !String(decoding: request.httpBody!, as: UTF8.self).contains("3ksaveccccccc"):
        answer = try JSONEncoder().encode([
          "bodies": ["3ksaveaaaaaaa": Self.walking, "3ksavebbbbbbb": Self.bark]
        ])
      case ("/api/saved/3ksavebbbbbbb/asset", _):
        answer = Self.picture(600, 400, .systemBrown, .systemOrange)
        type = "image/png"
      case ("/api/saved/3ksavebbbbbbb/file", _):
        answer = Self.printed
        type = "application/pdf"
      case ("/s2/favicons", "domain=example.org&sz=64"):
        answer = Self.picture(64, 64, .systemTeal, .white)
        type = "image/png"
      case ("/cover.png", _):
        answer = Self.picture(400, 600, .systemIndigo, .systemYellow)
        type = "image/png"
      case ("/walk.png", _):
        answer = Self.picture(1200, 630, .systemGreen, .systemMint)
        type = "image/png"
      // Once, or what the reader changed would be undone.
      case ("/api/sites", nil)
      where Self.isFirst.withLock({ isFirst in
        defer { isFirst = false }
        return isFirst
      }):
        answer = Data(Self.sites.utf8)
      case ("/api/sites/3kfeedaaaaaa/text", _), ("/api/sites/3kfeedbbbbbb/text", _):
        answer = try JSONEncoder().encode(
          ["html": JSONValue.string(Self.pages(4)), "whole": .bool(true)])
      case ("/api/v2/mentions", _) where Self.isDiscussed:
        answer = Data(Self.mentionCounts.utf8)
      case ("/api/v2/mention-lane", _) where Self.isDiscussed:
        let body = String(decoding: request.httpBody!, as: UTF8.self)
        let lane = ["bluesky", "margin", "semble"].first { body.contains("\"\($0)\"") } ?? ""
        answer = Data((Self.mentions[lane] ?? #"{"entries": []}"#).utf8)
      case ("/api/v2/following-links/for", _) where Self.isDiscussed:
        answer = Data(Self.sharers.utf8)
      case ("/avatar.png", _):
        answer = Self.picture(96, 96, .systemPink, .systemYellow)
        type = "image/png"
      case ("/api/sites/posts", nil): answer = Data(Self.longList.utf8)
      case ("/api/sites/3kfeeddddddd/posts", _): answer = Data(Self.harbor.utf8)
      case ("/api/sites/find", _): answer = Data(Self.found(request.url!.query!).utf8)
      case ("/api/extract", _)
      where String(decoding: request.httpBody!, as: UTF8.self).contains("ferns"):
        answer = Data(
          #"""
          {"title": "A field guide to ferns", "author": "Ada Example", "wordCount": 1400,
           "content": "<p>Ferns unroll.</p>"}
          """#.utf8)
      case ("/api/subscriptions", _): answer = Data(#"{"rkey": "3kfeedeeeeee"}"#.utf8)
      case ("/api/settings", _):
        let lastSeen = Self.hoursAgo(12)
        answer = Data(
          #"""
          {"feedsVisit": {"marker": null, "lastSeen": \#(lastSeen)},
          "backing": {"provider": "skyreader"}}
          """#.utf8)
      case ("/api/recommends", _): answer = Data(#"{"recommends": []}"#.utf8)
      case ("/api/linkblog/publication", _):
        answer = Data(#"{"name": "Walks and links", "format": "leaflet", "disabled": false}"#.utf8)
      case ("/api/linkblog/documents/did:plc:sample", _):
        answer = Data(#"{"documents": []}"#.utf8)
      case ("/api/linkblog/share", _): answer = Data("{}".utf8)
      case ("/api/v2/bluesky/image", _): answer = Data(#"{"blob": {}}"#.utf8)
      case ("/api/v2/bluesky/post", _):
        answer = Data(#"{"url": "https://bsky.app/profile/sample/post/1"}"#.utf8)
      case ("/api/integrations/margin/notes", _):
        answer = Data(#"{"uri": "at://sample/at.margin.note/3knote", "rkey": "3knote"}"#.utf8)
      // Making one private again takes a permission.
      case ("/api/integrations/margin/notes/3knote", _):
        answer = Data(#"{"error": "scope_upgrade_required"}"#.utf8)
        status = 403
      case ("/api/labels", _), ("/api/sites/3kfeedaaaaaa", _), ("/api/sites/3kfeedbbbbbb", _),
        ("/api/sites/3kfeeddddddd", _), ("/api/account/delete", _):
        answer = Data("{}".utf8)
      default: throw URLError(.notConnectedToInternet)
      }
      let response = HTTPURLResponse(
        url: request.url!, statusCode: status, httpVersion: nil,
        headerFields: ["Content-Type": type])!
      return (answer, response)
    }

    /// A dot on a ground.
    private static func picture(
      _ width: Double, _ height: Double, _ ground: UIColor, _ dot: UIColor
    ) -> Data {
      let size = CGSize(width: width, height: height)
      return UIGraphicsImageRenderer(size: size).pngData { context in
        ground.setFill()
        context.fill(CGRect(origin: .zero, size: size))
        dot.setFill()
        let across = min(width, height) * 0.7
        context.cgContext.fillEllipse(
          in: CGRect(
            x: (width - across) / 2, y: (height - across) / 2, width: across, height: across))
      }
    }

    private static let isDiscussed = CommandLine.arguments.contains("--discussion")

    private static let mentionCounts = """
      {"items": [{"url": "", "total": 11, "lanes": [
        {"lane": "bluesky", "label": "Bluesky", "count": 9, "capped": false},
        {"lane": "margin", "label": "margin.at", "count": 1, "capped": false},
        {"lane": "semble", "label": "Semble", "count": 1, "capped": false}]}]}
      """

    private static let mentions = [
      "bluesky": """
      {"entries": [
        {"did": "did:plc:ines", "handle": "ines.example", "displayName": "Ines Moreau",
         "avatar": "https://example.org/avatar.png", "createdAt": "\(daysAgo(2))",
         "note": "Reread this on the train. The part about sauntering gets better every year.",
         "url": "https://bsky.app/profile/ines.example/post/1", "likeCount": 48},
        {"did": "did:plc:tomas", "handle": "tomas.example", "displayName": null, "avatar": null,
         "createdAt": "\(daysAgo(5))", "note": "I disagree with half of it and keep coming back.",
         "url": "https://bsky.app/profile/tomas.example/post/1", "likeCount": 1},
        \((1...7).map {
          #"{"did": "did:plc:bot\#($0)", "handle": "links\#($0).example", "note": "https://example.com/walking", "url": "https://bsky.app/profile/links\#($0).example/post/1"}"#
        }.joined(separator: ", "))
      ]}
      """,
      "margin": """
      {"entries": [
        {"did": "did:plc:ada", "handle": "ada.example", "displayName": "Ada Lind", "avatar": null,
         "createdAt": "\(daysAgo(9))", "note": "Wildness, not wilderness. People misquote this.",
         "quote": "I wish to speak a word for Nature, for absolute Freedom and Wildness",
         "url": "https://margin.at/ada.example/1", "verb": "highlighted"}]}
      """,
      "semble": """
      {"entries": [
        {"did": "did:plc:ravi", "handle": "ravi.example", "displayName": "Ravi", "avatar": null,
         "createdAt": "\(daysAgo(20))", "url": "https://semble.so/url/1",
         "collections": [{"name": "Slow reading", "url": null}]}]}
      """,
    ]

    private static let sharers = """
      {"scopeRequired": false, "sharers": [
        {"did": "did:plc:mei", "handle": "mei.example", "name": "Mei Tan", "avatar": null,
         "kind": "quote", "postUri": "at://did:plc:mei/app.bsky.feed.post/1",
         "text": "Every walker should read this once.", "sharedAt": \(hoursAgo(30))}]}
      """

    private static let isForHome = CommandLine.arguments.contains("--home")

    /// Long enough to have pages, and the same words on each.
    private static let walking =
      isForHome
      ? pages(20) + "<p>In my walks I would fain return to my senses.</p>" + pages(20) : pages(40)

    private static func pages(_ count: Int) -> String {
      String(
        repeating: """
          <p>I wish to speak a word for Nature, for absolute Freedom and Wildness, as contrasted \
          with a Freedom and Culture merely civil, to regard man as an inhabitant, or a part and \
          parcel of Nature, rather than a member of society.</p>
          <p>I have met with but one or two persons in the course of my life who understood the art \
          of Walking, that is, of <a href="https://example.net/walks">taking walks</a>, who had a genius, so to speak, for <a href="https://example.com/bark">sauntering</a>.</p>

          """, count: count)
    }

    private static let bark =
      """
      <p>Bark grows over a wound from its edges.</p><img data-epub-src="rings.png" alt="Rings">
      """ + (CommandLine.arguments.contains("--media") ? media : "")

    /// A footnote, and a video with its transcript: Big Buck Bunny, which is free to show.
    private static let media = """
      <p>It never heals the wood beneath<sup><a href="#fn1">1</a></sup>, as the film shows.</p>
      <iframe src="https://www.youtube.com/embed/aqz-KE-bpKQ"></iframe>
      <h2>Transcript</h2>
      """
      + (0..<30).map {
        let time = String(format: "%d:%02d", $0 / 6, $0 % 6 * 10)
        return "<p><strong>\(time)</strong> · What is being said at \(time), more or less.</p>"
      }.joined()
      + "<ol><li id=\"fn1\"><p>It walls it off, and grows new wood around it.</p></li></ol>"

    /// `bark` on the second of four pages, its second line a link back to the first.
    private static var printed: Data {
      let paper = CGRect(x: 0, y: 0, width: 612, height: 792)
      return UIGraphicsPDFRenderer(bounds: paper).pdfData { context in
        let words = [NSAttributedString.Key.font: UIFont.systemFont(ofSize: 24)]
        for page in 1...4 {
          context.beginPage()
          // Links are placed on the page itself, which isn't upside down as UIKit's drawing is.
          let upright = context.cgContext.ctm
          if page == 1 {
            context.cgContext.addDestination("start" as CFString, at: CGPoint.zero.applying(upright))
          }
          ("Figure \(page)" as NSString).draw(at: CGPoint(x: 72, y: 72), withAttributes: words)
          UIColor.systemBrown.setStroke()
          for ring in 1...6 {
            let across = Double(ring * 60)
            context.cgContext.strokeEllipse(
              in: CGRect(x: 306 - across / 2, y: 400 - across / 2, width: across, height: across))
          }
          guard page == 2 else { continue }
          ("Bark grows over a wound\nfrom its edges." as NSString).draw(
            at: CGPoint(x: 72, y: 110), withAttributes: words)
          context.cgContext.setDestination(
            "start" as CFString,
            for: CGRect(x: 72, y: 140, width: 160, height: 28).applying(upright))
        }
      }
    }

    private static func hoursAgo(_ hours: Double) -> Int {
      Int((Date.now.timeIntervalSince1970 - hours * 3600) * 1000)
    }

    private static func post(
      _ id: String, _ title: String, _ hours: Double, _ more: String = "", words: Int = 800
    ) -> String {
      """
      {"id": "\(id)", "url": "https://example.org/\(id)", "title": "\(title)", "author": null,
       "excerpt": "The first few lines of it, for a site that has lots of room.", "image": null,
       "publishedAt": \(hoursAgo(hours)), "words": \(words), "read": false, "hidden": false,
       "warning": null\(more)}
      """
    }

    private static let isFirst = OSAllocatedUnfairLock(initialState: true)

    private static let sites = """
      {"sites": [
        {"rkey": "3kfeedaaaaaa", "kind": "feed", "title": "Field notes",
         "siteUrl": "https://example.org", "icon": null, "folder": "Slow", "room": 2, "rules": [],
         "posts": [\(post("owls", "What the owls were saying", 2)),
                   \(post("moss", "A year of moss", 30)),
                   \(post("frost", "Frost on the inside", 50)),
                   \(post("mud", "In praise of mud", 90))]},
        {"rkey": "3kfeedbbbbbb", "kind": "document", "title": "The long way",
         "siteUrl": "https://example.net", "icon": null, "folder": null, "room": 1, "rules": [],
         "posts": [\(post("bridge", "The bridge that moved", 60)),
                   \(post("ferry", "Waiting for the ferry", 100))]},
        {"rkey": "3kfeeddddddd", "kind": "feed", "title": "Harbor",
         "siteUrl": "https://harbor.example", "icon": null, "folder": null, "room": 2,
         "rules": [], "posts": [\(harborPosts.prefix(4).joined(separator: ", "))]},
        {"rkey": "3kfeedcccccc", "kind": "feed", "title": "Seldom",
         "siteUrl": "https://example.com", "icon": null, "folder": null, "room": 2, "rules": [],
         "posts": [\(post("quiet", "On being quiet", 9000))]}
      ]}
      """

    private static let harborPosts = [
      post("boats", "Open thread: boats", 70), post("nets", "Open thread: nets", 80, words: 60),
      post("light", "The harbor light", 95), post("tides", "Reading the tides", 120),
      post("ropes", "Open thread: ropes", 300),
    ]

    private static let harbor =
      #"{"posts": [\#(harborPosts.joined(separator: ", "))], "next": null}"#

    private static let longList = """
      {"posts": [\(post("owls", "What the owls were saying", 2, #", "site": "3kfeedaaaaaa""#)),
                 \(post("bridge", "The bridge that moved", 60, #", "site": "3kfeedbbbbbb""#)),
                 \(post("light", "The harbor light", 95, #", "site": "3kfeeddddddd""#))],
       "next": null}
      """

    private static func found(_ query: String) -> String {
      query.contains("tide.example")
        ? #"""
        {"named": [], "found": [
          {"kind": "feed", "source": "https://tide.example/feed", "author": null, "title": "Tide",
           "siteUrl": "https://tide.example/", "icon": null, "rkey": null,
           "posts": [{"title": "Low water", "publishedAt": 1790000000000}]}]}
        """#
        : #"""
        {"found": [], "named": [
          {"title": "Tide", "siteUrl": "https://tide.example/", "icon": null}]}
        """#
    }

    /// Read just now.
    private static let underWay = """
      {"paragraphIndex": 9, "totalParagraphs": 81,
       "lastReadAt": \(Int(Date.now.timeIntervalSince1970 * 1000))}
      """

    private static func daysAgo(_ days: Int) -> String {
      Calendar.current.date(byAdding: .day, value: -days, to: .now)!
        .formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    /// The first has never been seen again, so it comes before the other.
    private static let highlights = """
      [{"id": "senses", "createdAt": 1790000000000,
        "selector": {"type": "TextQuoteSelector",
                     "exact": "In my walks I would fain return to my senses."}},
       {"id": "word", "createdAt": 1791000000000, "lastReviewedAt": 1794000000000,
        "note": "How it begins", "tags": ["nature"],
        "selector": {"type": "TextQuoteSelector", "exact": "I wish to speak a word for Nature"}}]
      """

    /// Seen after both of those.
    private static let barkHighlights = """
      [{"id": "bark", "createdAt": 1792000000000, "lastReviewedAt": 1795000000000,
        "tags": ["nature", "slow"], "pinnedAt": 1795000000000,
        "selector": {"type": "TextQuoteSelector",
                     "exact": "Bark grows over a wound from its edges."}}]
      """

    private static let library = """
      {
        "full": true, "cursor": "1.1", "more": false,
        "removedSaves": [], "removedCollections": [],
        "collections": [
          {"id": "3kshelfaaaaaa", "name": "Trees", "description": null, "position": 0,
           "pinned": false, "saves": ["3ksavebbbbbbb"]},
          {"id": "3kshelfbbbbbb", "name": "Articles I keep thinking about", "description": null,
           "position": 1, "pinned": \(isForHome),
           "saves": ["3ksaveddddddd", "3ksaveeeeeeee", "3ksaveaaaaaaa"]},
          {"id": "3kshelfcccccc", "name": "Seeds", "description": null, "position": 2,
           "pinned": true, "saves": ["3ksaveeeeeeee"]},
          {"id": "3kshelfdddddd", "name": "To read deeply", "description": null, "position": 3,
           "pinned": false, "saves": ["3ksaveaaaaaaa", "3ksaveddddddd"]},
          {"id": "3kshelfeeeeee", "name": "Empty", "description": null, "position": 4,
           "pinned": false, "saves": []}
        ],
        "saves": [
          {"rkey": "3ksaveaaaaaaa", "url": "https://example.com/walking", "title": "Walking",
           "author": "Henry David Thoreau",
           "description": "I wish to speak a word for Nature, for absolute Freedom and Wildness.",
           "contentType": "article", "domain": "example.com",
           "wordCount": 12000, "savedAt": "\(daysAgo(0))", "shelved": false,
           "archivedAt": null, "tags": [], "readings": [], "collections": [],
           "highlights": \(isForHome ? highlights : "[]"),
           "progress": \(isForHome ? underWay : "null")},
          {"rkey": "3ksavebbbbbbb", "url": "https://example.com/bark", "contentType": "pdf",
           "title": "How bark heals: wound response in temperate broadleaved trees, and what it tells us about age",
           "author": "A. Forester", "domain": "example.com", "wordCount": 6400,
           "savedAt": "\(daysAgo(3))", "shelved": true, "archivedAt": null, "tags": [],
           "readings": [], "highlights": \(isForHome ? barkHighlights : "[]"),
           "collections": ["3kshelfaaaaaa"]},
          {"rkey": "3ksaveddddddd", "url": "https://example.org/notebook", "contentType": "article",
           "title": "A notebook fit for a walk", "domain": "example.org", "wordCount": 3600,
           "image": "https://example.org/walk.png",
           "description": "I made one that opens to today and forgets nothing. It took a weekend, and I have carried it since.",
           "savedAt": "\(daysAgo(40))", "shelved": true, "archivedAt": null, "tags": [],
           "readings": [], "highlights": [], "collections": [],
           "resurfaceAt": \(isForHome ? "1795500000000" : "null"),
           "progress": {"paragraphIndex": 11, "totalParagraphs": 40, "lastReadAt": 1795000000000}},
          {"rkey": "3ksaveeeeeeee", "url": "https://example.org/seeds", "contentType": "epub",
           "title": "The dispersion of seeds", "author": "Henry David Thoreau",
           "image": "https://example.org/cover.png", "wordCount": 60000,
           "savedAt": "\(daysAgo(50))", "shelved": true, "archivedAt": 1796000000000,
           "tags": [], "readings": [], "highlights": [], "collections": [],
           "progress": {"paragraphIndex": 135, "totalParagraphs": 400, "lastReadAt": 1796000000000}},
          {"rkey": "3ksaveccccccc", "url": "https://example.com/salt", "contentType": "article",
           "itemGuid": "frost",
           "title": "Salt &amp; light", "domain": "example.com", "wordCount": 900,
           "savedAt": "\(daysAgo(20))", "shelved": false, "archivedAt": 1796000000000,
           "tags": [], "readings": [], "highlights": [], "collections": []}
        ]
      }
      """
  }
#endif
