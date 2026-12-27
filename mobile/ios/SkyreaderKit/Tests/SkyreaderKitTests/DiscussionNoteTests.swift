import XCTest

@testable import SkyreaderKit

/// The cases of frontend/src/lib/utils/discussionNote.test.ts.
final class DiscussionNoteTests: XCTestCase {
  private let title = "Never Be Angry at Work"

  private func check(
    _ note: String, _ titles: [String]? = nil, is expected: String?, line: UInt = #line
  ) {
    XCTAssertEqual(note.withoutLinkAndTitle(titles ?? [title]), expected, line: line)
  }

  func testWhatWasSaidIsKept() {
    for note in [
      "Best take on this I have read all year.",
      "“Never Be Angry at Work” changed my management style",
      "\"Never Be Angry at Work\" is required reading",
      "The bit about anger at work is the good part",
      "@alice.example.com said it first",
      "Credit to @bob.example.com",
      "I rewrote it in node.js and regretted it.",
      "Worth reading (etc.) if you have time",
      "The comments are better than the post",
    ] { check(note, is: note) }
    check("a plain thought", [], is: "a plain thought")
    check("Notes on the talk", ["Notes"], is: "Notes on the talk")
    let asks = "What Is the Purpose of Protocols? asks Paul, and answers well"
    check(asks, ["What Is the Purpose of Protocols?"], is: asks)
    check("A/B testing is underrated", ["A/B testing"], is: "A/B testing is underrated")
  }

  func testNothingButTheLinkIsNothing() {
    for note in [
      "https://www.seangoedecke.com/you-should-never-be-angry/",
      "Never be angry at work!",
      "Never Be Angry at Work https://www.seangoedecke.com/angry/ (https://news.ycombinator.com/item?id=49396811)",
      "Never Be Angry at Work Discussion",
      "Comments",
      "discussion: https://news.ycombinator.com/item?id=1",
      "Never Be Angry at Work ( https://example.com/a )",
      "   ", "",
    ] { check(note, is: nil) }
  }

  func testALongNoteDoesntHoldUpTheApp() {
    let start = ContinuousClock.now
    for piece in ["a-", "a."] {
      _ = String(repeating: piece, count: 20000).withoutLinkAndTitle([title])
    }
    XCTAssertLessThan(ContinuousClock.now - start, .seconds(5))
  }

  func testTheHeadlineAndTheLinkAreTakenOff() {
    check("Never Be Angry at Work comments · 4 points", is: "comments · 4 points")
    check("Worth reading: Never Be Angry at Work", is: "Worth reading")
    check(
      "Paul's article prompted a long one from me: What is the purpose of protocols?\n\nconnectedplaces.online/the-purpose-...",
      ["The Purpose of Protocols", "Connected Places"],
      is: "Paul's article prompted a long one from me: What is the purpose of protocols?")
    check("“Never Be Angry at Work” — worth your time", is: "worth your time")
    check("A/B testing: worth your time", ["A/B testing"], is: "worth your time")
    check("Never Be Angry at Work\nWorth your time", is: "Worth your time")
    check(
      "Some weekend thoughts on how LLMs change the way we start new projects. lucumr.pocoo.org/2026/8/22/fa...",
      is: "Some weekend thoughts on how LLMs change the way we start new projects.")
    check(
      "Fascinating that @alice.example.com and @bob.example.com published these thoughts https://example.com/article",
      is: "Fascinating that @alice.example.com and @bob.example.com published these thoughts")
    check(
      "@alice.example.com shared example.com/story and example.org/another…",
      is: "@alice.example.com shared and")
    check(
      "Armin Ronacher's Thoughts and Writings lucumr.pocoo.org/2026/8/22/fa... 的確有這種感覺",
      ["Fast and Hard Code", "Armin Ronacher's Thoughts and Writings"], is: "的確有這種感覺")
    check(
      "Never Be Angry at Work\nA useful follow-up https://example.com/article",
      is: "A useful follow-up")
  }
}
