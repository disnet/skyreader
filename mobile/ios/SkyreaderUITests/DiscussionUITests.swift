import XCTest

@MainActor
final class DiscussionUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
  }

  override func tearDown() async throws { snapshot("discussion-end") }

  private func launch(_ arguments: String...) {
    app.launchArguments = ["--sample-library", "--discussion", "-reader", "0"] + arguments
    app.launch()
  }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func openShortText() {
    let queue = app.tabBars.buttons["Queue"]
    XCTAssertTrue(queue.waitForExistence(timeout: 20))
    queue.tap()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'How bark heals'"))
    XCTAssertTrue(row.firstMatch.waitForExistence(timeout: 20))
    row.firstMatch.tap()
    // WebKit can take over a minute to start a page on CI's Macs.
    XCTAssertTrue(atTheEnd.waitForExistence(timeout: 120))
  }

  private var atTheEnd: XCUIElement { app.buttons["end-discussion"] }

  /// By its corner: the system sometimes says the button is as large as the whole list, whose
  /// middle is someone's post.
  private func goBack() {
    app.buttons["ground-back"].coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: 24, dy: 22)).tap()
  }

  func testFromTheEndOfATextAndFromUnderThePage() {
    launch()
    openShortText()
    snapshot("discussion-button")
    atTheEnd.tap()
    let first = app.buttons.matching(identifier: "mention").firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 10))
    XCTAssertTrue(first.label.contains("Mei Tan"), "someone the reader follows leads")
    snapshot("discussion")
    let more = app.buttons["2 more"]
    for _ in 0..<4 where !(more.exists && more.isHittable) { app.swipeUp() }
    more.tap()
    XCTAssertTrue(more.waitForNonExistence(timeout: 5))
    snapshot("discussion-linked")
    goBack()
    XCTAssertTrue(atTheEnd.waitForExistence(timeout: 5), "back to the text")

    app.buttons["Collections and more"].tap()
    app.buttons["More"].tap()
    let row = app.buttons["discussion"]
    XCTAssertTrue(row.waitForExistence(timeout: 5))
    snapshot("discussion-row")
    row.tap()
    XCTAssertTrue(first.waitForExistence(timeout: 5))
    goBack()
    XCTAssertTrue(row.waitForExistence(timeout: 5), "back to the ground")
  }

  func testBesideTheSitesNextPost() {
    launch()
    app.tabBars.buttons["Feeds"].tap()
    let post = app.buttons.matching(identifier: "post")
      .matching(NSPredicate(format: "label CONTAINS 'What the owls were saying'")).firstMatch
    XCTAssertTrue(post.waitForExistence(timeout: 30))
    post.tap()
    let position = app.descendants(matching: .any).matching(identifier: "position").firstMatch
    expectation(for: NSPredicate(format: "value BEGINSWITH 'Page '"), evaluatedWith: position)
    waitForExpectations(timeout: 120)
    // Scrolling, the text always ends above the buttons. A full last page has no room for them.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.4)).tap()
    let strip = app.descendants(matching: .any).matching(identifier: "post-strip").firstMatch
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    strip.tap()
    app.buttons["Appearance"].tap()
    let scroll = app.buttons["Scroll"]
    XCTAssertTrue(scroll.waitForExistence(timeout: 5))
    scroll.tap()
    app.buttons["read-on"].tap()
    XCTAssertTrue(app.buttons["read-on"].waitForNonExistence(timeout: 5))
    for _ in 0..<10 where !atTheEnd.exists {
      app.webViews.firstMatch.swipeUp()
      _ = atTheEnd.waitForExistence(timeout: 1)
    }
    XCTAssertTrue(atTheEnd.exists)
    XCTAssertTrue(app.buttons["next-post"].isHittable)
    snapshot("discussion-post")
  }

  func testLargeTextInTheDark() {
    launch(
      "--dark", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityL")
    openShortText()
    snapshot("discussion-button-large")
    atTheEnd.tap()
    let first = app.buttons.matching(identifier: "mention").firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 10))
    snapshot("discussion-large")
  }
}
