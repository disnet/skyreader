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
    let archived = NSPredicate(format: "label CONTAINS 'Frost' AND label CONTAINS 'Done'")
    XCTAssertTrue(app.buttons.matching(archived).firstMatch.waitForExistence(timeout: 5))
    XCTAssertFalse(post("In praise of mud").exists, "a site has room for three")
    XCTAssertFalse(post("Waiting for the ferry").exists, "and one with a line, for one")
    snapshot("feeds")

    // Pinched open, and closed again to a line.
    let first = app.staticTexts["The first few lines of it, for a site that has lots of room."]
    post("A year of moss").pinch(withScale: 1.7, velocity: 2)
    XCTAssertTrue(
      post("What the owls were saying").label.contains("first few lines") || first.exists)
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

    // One down to a line can be given more from there.
    let more = app.buttons["More for The long way"]
    for _ in 0..<4 where !(more.exists && more.isHittable) { app.swipeUp() }
    more.tap()
    XCTAssertTrue(app.buttons["All its posts"].waitForExistence(timeout: 5))
    app.buttons["Some"].tap()
    XCTAssertTrue(post("Waiting for the ferry").waitForExistence(timeout: 5))
  }

  func testPostsThatAreAlikeCanBeHiddenAndAreStillOnTheSitesPage() {
    let boats = post("Open thread: boats")
    for _ in 0..<4 where !(boats.exists && boats.isHittable) { app.swipeUp() }
    boats.swipeLeft()
    app.buttons["Hide"].tap()
    let every = app.buttons["Hide every “Open thread”"]
    XCTAssertTrue(every.waitForExistence(timeout: 5))
    snapshot("feeds-hide-every")
    every.tap()
    XCTAssertTrue(post("Open thread: nets").waitForNonExistence(timeout: 5))
    XCTAssertTrue(post("Reading the tides").exists)

    // On its own page they're still there, with the reason.
    app.buttons.matching(identifier: "site")
      .matching(NSPredicate(format: "label CONTAINS 'Harbor'")).firstMatch.tap()
    let rule = "Title has “Open thread:”"
    XCTAssertTrue(app.staticTexts[rule].firstMatch.waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Its three newest titles."].exists)
    snapshot("feeds-site")
    app.buttons["Hide some more…"].tap()
    let words = app.textFields["rule-words"]
    XCTAssertTrue(words.waitForExistence(timeout: 5))
    words.tap()
    words.typeText("light")
    XCTAssertTrue(app.buttons["Hide this one, and any like it"].waitForExistence(timeout: 5))
    snapshot("feeds-rule")
    app.buttons["Cancel"].tap()
    app.buttons["Stop hiding: \(rule)"].tap()
    XCTAssertTrue(app.staticTexts["Showing them again"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Hide some posts…"].exists)
    let unfollow = app.buttons["Unfollow"]
    for _ in 0..<4 where !(unfollow.exists && unfollow.isHittable) { app.swipeUp() }
    unfollow.tap()
    XCTAssertTrue(app.staticTexts["Unfollowed Harbor"].waitForExistence(timeout: 5))
    // By its name: that a first match isn't there can take a slow Mac longer than Undo stays.
    XCTAssertTrue(app.buttons["More for Field notes"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["More for Harbor"].waitForNonExistence(timeout: 5))
    app.buttons["Undo"].tap()
    XCTAssertTrue(post("The harbor light").waitForExistence(timeout: 5))
  }

  func testTheFoldedListTheLongOneAndFindingASite() {
    app.buttons["show"].tap()
    app.buttons["Arrange sites"].tap()
    let room = app.descendants(matching: .any)["How much of The long way to show"]
    XCTAssertTrue(room.waitForExistence(timeout: 5))
    snapshot("feeds-folded")
    room.buttons["None"].tap()
    let isAway = app.staticTexts["The long way isn’t shown now"]
    XCTAssertTrue(isAway.waitForExistence(timeout: 5))
    app.navigationBars.buttons["Done"].tap()
    XCTAssertTrue(post("What the owls were saying").waitForExistence(timeout: 5))
    XCTAssertFalse(post("The bridge that moved").exists)

    app.buttons["show"].tap()
    app.buttons["One long list"].tap()
    let light = post("The harbor light")
    XCTAssertTrue(light.waitForExistence(timeout: 5))
    XCTAssertTrue(light.label.contains("Harbor"))
    XCTAssertFalse(post("The bridge that moved").exists, "it has no room")
    snapshot("feeds-long-list")

    app.buttons["Find a site"].tap()
    let field = app.textFields["find-site"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("tide")
    let named = app.buttons["named-site"].firstMatch
    XCTAssertTrue(named.waitForExistence(timeout: 10))
    named.tap()
    XCTAssertTrue(app.staticTexts["Low water"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["follow"].exists)
    snapshot("feeds-find")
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

    // Pulled up, there's what there is for a save. Filing a post saves it.
    strip.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .press(forDuration: 0.05, thenDragTo: at(0.5, 0.5))
    let readOn = app.buttons["read-on"]
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    let seeds = app.buttons["Seeds"]
    XCTAssertTrue(seeds.waitForExistence(timeout: 5))
    seeds.tap()
    XCTAssertTrue(seeds.isSelected)
    XCTAssertTrue(app.buttons["Take out of Queue"].exists)
    snapshot("post-ground")
    app.buttons["More"].tap()
    XCTAssertTrue(app.buttons["Tags"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["Edit details"].exists)
    snapshot("post-ground-up")
    app.buttons["Less"].tap()
    readOn.tap()
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
    XCTAssertTrue(strip.waitForExistence(timeout: 5))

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
