import XCTest

@testable import SkyreaderKit

/// The web app's cases, from `addInput.test.ts`, where the two have the same rules.
final class AddInputTests: XCTestCase {
  func testAPage() {
    for text in [
      "https://example.com/2026/a-post", "https://example.com/?p=12", "example.com/a-post",
      "https://www.youtube.com/watch?v=abc", "https://medium.com/@ada/a-post-123",
      "http://localhost:3000/a-post",
    ] {
      guard case .link(_, by: nil) = AddInput(text) else { return XCTFail(text) }
    }
    XCTAssertEqual(
      AddInput("Great read https://www.example.com/a?b=1#c"),
      .link("https://www.example.com/a?b=1#c"))
    XCTAssertEqual(AddInput("example.com/a"), .link("https://example.com/a"))
    XCTAssertEqual(
      AddInput("https://bsky.app/profile/ada.example/post/3abc"),
      .link("https://bsky.app/profile/ada.example/post/3abc", by: "ada.example"))
  }

  func testWhatFollowsTheAddressIsLeftOut() {
    for (text, url) in [
      ("See https://example.com/one.", "https://example.com/one"),
      ("Read this (https://example.com/one).", "https://example.com/one"),
      ("[x](https://example.com/one)", "https://example.com/one"),
      ("See https://example.com/a_(b)", "https://example.com/a_(b)"),
      ("https://example.com/what?", "https://example.com/what?"),
      ("https://example.org/wiki/Warner_Bros.", "https://example.org/wiki/Warner_Bros."),
    ] { XCTAssertEqual(AddInput(text), .link(url)) }
  }

  func testSomewhereToFollow() {
    for text in [
      "example.com", " https://www.example.com/ ", "https://example.com/feed.xml",
      "https://example.com/feed/", "https://example.com/blog/rss", "https://example.com/#about",
      "https://feeds.example.com/show", "https://www.youtube.com/@ada",
      "https://www.youtube.com/playlist?list=PL1", "https://medium.com/@ada", "münchen.de",
      "xn--e1afmkfd.xn--p1ai",
    ] {
      guard case .site = AddInput(text) else { return XCTFail(text) }
    }
  }

  func testAPerson() {
    for (text, id) in [
      ("@ada.example", "ada.example"), ("did:plc:abc", "did:plc:abc"),
      ("ada.bsky.social", "ada.bsky.social"),
      ("https://bsky.app/profile/ada.example", "ada.example"),
      ("https://bsky.app/profile/did%3Aplc%3Aabc", "did:plc:abc"),
    ] { XCTAssertEqual(AddInput(text), .person(id)) }
  }

  func testWords() {
    for text in [
      "slow reading", "essays", "@ada", "ada@example.com", "e.g.", "3.14", "https://", "https://%",
      "wait...what", "foo.bar!", "hello,world.com", "“quoted.phrase”", "@ ada.example",
    ] {
      XCTAssertEqual(AddInput(text), .words, text)
    }
    XCTAssertEqual(AddInput("  "), .empty)
    XCTAssertNotEqual(AddInput("https://bsky.app/profile/%E0%A4%A"), .empty)
  }

  func testWhatItIsCalled() {
    XCTAssertEqual(AddInput.host(of: "https://WWW.Example.com:80/a@b"), "example.com")
    XCTAssertEqual(AddInput.host(of: "https://me:x@example.com?q"), "example.com")
  }

  func testWhereToLook() {
    XCTAssertEqual(AddInput("example.com").places, ["https://example.com"])
    XCTAssertEqual(
      AddInput("@ada.example").places,
      ["https://ada.example", "https://bsky.app/profile/ada.example"])
    XCTAssertEqual(
      AddInput("ada.bsky.social").places, ["https://bsky.app/profile/ada.bsky.social"])
    XCTAssertEqual(AddInput("words").places, [])
  }
}
