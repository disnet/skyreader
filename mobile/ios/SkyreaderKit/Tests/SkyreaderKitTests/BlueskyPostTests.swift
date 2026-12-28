import Foundation
import XCTest

@testable import SkyreaderKit

/// As `frontend/src/lib/utils/blueskyPost.test.ts` has them.
final class BlueskyPostTests: XCTestCase {
  private let article = "https://www.example.com/essays/2026/on-reading-slowly"
  private let discussion = "Discussion: read.skyreader.app/example.com/essays/…"

  private func post(
    _ words: String = "", _ quotes: [String] = [], asImages: Bool = true, about: String? = nil,
    server: String = "https://api.skyreader.app"
  ) -> BlueskyPost {
    BlueskyPost(
      saying: words, quoting: quotes, asImages: asImages, about: about ?? article,
      server: URL(string: server)!)
  }

  func testQuotesAsImagesLeaveTheLinkInTheText() {
    let post = post(" Worth reading. ", ["First passage.", " ", "Second."])
    XCTAssertEqual(post.images, ["First passage.", "Second."])
    XCTAssertEqual(post.linkText, "example.com/essays/2026/on-read…")
    XCTAssertEqual(post.text, "Worth reading.\n\nexample.com/essays/2026/on-read…\n\(discussion)")
    XCTAssertEqual(post.discussionURL, "https://read.skyreader.app/\(article)")
    XCTAssertFalse(post.isTrimmed)
  }

  func testQuotesInTheTextLeaveTheLinkToTheCard() {
    let post = post("My take.", ["A line\nbroken."], asImages: false)
    XCTAssertEqual(post.text, "My take.\n\n“A line broken.”\n\n\(discussion)")
    XCTAssertEqual(post.images, [])
    XCTAssertNil(post.linkText)
  }

  func testNothingWritten() {
    XCTAssertEqual(post().text, discussion)
    XCTAssertEqual(post("", ["q"]).text, "example.com/essays/2026/on-read…\n\(discussion)")
  }

  func testWhatsWrittenIsCutAndTheLinksAreNot() {
    let post = post(String(repeating: "word ", count: 100), ["q"])
    XCTAssertTrue(post.isTrimmed)
    XCTAssertLessThanOrEqual(post.text.count, BlueskyPost.limit)
    XCTAssertTrue(post.text.hasSuffix("word…\n\nexample.com/essays/2026/on-read…\n\(discussion)"))
  }

  func testAtMostFourQuotes() {
    XCTAssertEqual(post("", ["a", "b", "c", "d", "e"]).images, ["a", "b", "c", "d"])
  }

  func testCuts() {
    XCTAssertEqual(BlueskyPost.fit("the quick brown fox jumps", into: 18), "the quick brown…")
    let long = String(repeating: "a", count: 40)
    XCTAssertEqual(BlueskyPost.fit("See https://example.com/\(long) for", into: 30), "See…")
    XCTAssertEqual(BlueskyPost.fit("See #\(long) for", into: 30), "See…")
    XCTAssertEqual(BlueskyPost.fit("👩‍👩‍👧👩‍👩‍👧", into: 2), "👩‍👩‍👧👩‍👩‍👧")
  }

  func testDiscussionPages() {
    let staging = post(about: "https://a.io?x=1#top", server: "https://api-staging.skyreader.app")
    XCTAssertEqual(staging.discussionURL, "https://staging-read.skyreader.app/https://a.io/?x=1")
    XCTAssertEqual(staging.discussionText, "staging-read.skyreader.app/a.io?x=1")
    XCTAssertEqual(
      post(about: "https://a.io/x", server: "http://127.0.0.1:8787").discussionText,
      "127.0.0.1:5175/link/a.io/x")
    XCTAssertNil(post("Hello", about: "http://localhost/x").discussionURL)
    XCTAssertEqual(post("Hello", about: "http://localhost/x").text, "Hello")
  }
}
