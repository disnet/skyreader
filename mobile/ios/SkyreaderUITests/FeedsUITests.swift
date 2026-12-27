import XCTest

@MainActor
final class FeedsUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
    // As they come, whatever a test before left.
    app.launchArguments = ["--sample-library", "-reader", "0"]
    app.launch()
    app.tabBars.buttons["Feeds"].tap()
    XCTAssertTrue(post("What the owls were saying").waitForExistence(timeout: 30))
  }

  override func tearDown() async throws { snapshot("feeds-end") }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func post(_ title: String) -> XCUIElement {
    app.buttons.matching(identifier: "post")
      .matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
  }

  private var position: XCUIElement {
    app.descendants(matching: .any).matching(identifier: "position").firstMatch
  }

  private func at(_ x: Double, _ y: Double) -> XCUICoordinate {
    app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
  }

  /// WebKit can take over a minute to start a page on CI's Macs.
  private func waitForPage() {
    XCTAssertTrue(position.waitForExistence(timeout: 20))
    expectation(for: NSPredicate(format: "value BEGINSWITH 'Page '"), evaluatedWith: position)
    waitForExpectations(timeout: 120)
  }

  func testSitesAndTheirPosts() {
    XCTAssertTrue(post("Frost on the inside").exists)
    XCTAssertFalse(post("In praise of mud").exists, "a site has room for three")
    XCTAssertFalse(post("Waiting for the ferry").exists, "and one with a line, for one")
    snapshot("feeds")

    // Pinched open, and closed again to a line.
    let first = app.staticTexts["The first few lines of it, for a site that has lots of room."]
    post("A year of moss").pinch(withScale: 1.7, velocity: 2)
    XCTAssertTrue(post("What the owls were saying").label.contains("first few lines") || first.exists)
    snapshot("feeds-lots")
    XCTAssertEqual(position.exists, false, "a pinch doesn't open anything")
    post("A year of moss").pinch(withScale: 0.7, velocity: -2)

    // Hidden, the next takes its place, until it's undone.
    let owls = post("What the owls were saying")
    XCTAssertTrue(owls.waitForExistence(timeout: 5))
    owls.swipeLeft()
    app.buttons["Hide"].tap()
    XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
    XCTAssertTrue(owls.waitForNonExistence(timeout: 5))
    app.buttons["Undo"].tap()
    XCTAssertTrue(owls.waitForExistence(timeout: 5))
    owls.swipeRight()
    app.buttons["Save to Queue"].tap()
    XCTAssertTrue(app.staticTexts["In your Queue"].waitForExistence(timeout: 5))
    snapshot("feeds-saved")
  }

  func testAPostOpensFromItsRowAndGoesBack() {
    post("What the owls were saying").tap()
    waitForPage()
    snapshot("post")
    // The controls, with a tap clear of the links, and along the site's posts.
    at(0.5, 0.3).tap()
    let strip = app.descendants(matching: .any).matching(identifier: "post-strip").firstMatch
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    snapshot("post-lifted")
    at(0.6, strip.frame.midY / app.frame.height).press(
      forDuration: 0.01, thenDragTo: at(0.1, strip.frame.midY / app.frame.height))
    XCTAssertTrue(
      app.webViews.staticTexts["A year of moss"].firstMatch.waitForExistence(timeout: 60))
    snapshot("post-next")
    at(0, 0.5).press(forDuration: 0.01, thenDragTo: at(0.9, 0.5))
    XCTAssertTrue(position.waitForNonExistence(timeout: 5))
    XCTAssertTrue(post("A year of moss").isHittable)
  }
}
