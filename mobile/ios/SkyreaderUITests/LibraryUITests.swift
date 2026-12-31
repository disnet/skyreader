import XCTest

@MainActor
final class LibraryUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
  }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func row(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  /// Not where the app opens.
  private func showQueue() {
    let queue = app.tabBars.buttons["Queue"]
    XCTAssertTrue(queue.waitForExistence(timeout: 20))
    queue.tap()
  }

  func testSignInWaitsForAHandle() {
    app.launchArguments = ["--signed-out", "-handle", ""]
    app.launch()
    let button = app.buttons["Sign in"]
    XCTAssertTrue(button.waitForExistence(timeout: 20))
    XCTAssertFalse(button.isEnabled)
    snapshot("sign-in")
  }

  func testDoneAndTheShelfWithoutAConnection() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20))
    XCTAssertTrue(row("How bark heals").exists)
    XCTAssertFalse(row("Salt & light").exists, "done")
    XCTAssertTrue(app.staticTexts["Today"].exists)
    XCTAssertTrue(app.staticTexts["1 month ago"].exists)
    snapshot("queue")

    row("Walking").swipeRight()
    let sheet = app.navigationBars["Collections for 1 save"]
    if !sheet.waitForExistence(timeout: 2) { app.buttons["Add to collection"].tap() }
    XCTAssertTrue(sheet.waitForExistence(timeout: 5))
    snapshot("queue-collections")
    sheet.buttons["Done"].tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
    row("Walking").swipeLeft()
    let done = app.buttons["Done"]
    if done.waitForExistence(timeout: 2) { done.tap() }
    XCTAssertTrue(row("Walking").waitForNonExistence(timeout: 5))
    snapshot("queue-done")

    // It says where it went, and shows it.
    app.buttons["Show"].tap()
    XCTAssertTrue(app.navigationBars["Everything"].waitForExistence(timeout: 5))
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
    XCTAssertTrue(row("Salt & light").exists)
    XCTAssertFalse(row("How bark heals").exists, "still to read")
    snapshot("shelf-done")
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 5))
    snapshot("shelf")
    row("Kept").tap()
    XCTAssertTrue(row("A notebook").waitForExistence(timeout: 5))
    snapshot("kept")
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 5))
    row("Everything").tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertTrue(row("Walking").exists)
    snapshot("everything")

    // Asked for from the Queue once the Shelf is open, with the list at another part.
    for _ in 0..<2 {
      app.tabBars.buttons["Queue"].tap()
      XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
      if !app.buttons["show-done"].isHittable { app.swipeUp() }
      app.buttons["show-done"].tap()
      XCTAssertTrue(app.navigationBars["Everything"].waitForExistence(timeout: 5))
      XCTAssertTrue(row("How bark heals").waitForNonExistence(timeout: 5))
      XCTAssertTrue(row("Walking").exists)
      app.segmentedControls.buttons.element(boundBy: 1).tap()
      XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    }
    app.navigationBars.buttons.firstMatch.tap()

    XCTAssertTrue(row("Trees").waitForExistence(timeout: 5))
    row("Trees").tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertFalse(row("Walking").exists)
    row("How bark heals").tap()
    let page = app.webViews.firstMatch
    XCTAssertTrue(page.staticTexts.firstMatch.waitForExistence(timeout: 60))
    page.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).press(
      forDuration: 0.01,
      thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
    XCTAssertTrue(
      app.navigationBars["Trees"].waitForExistence(timeout: 5), "back in the collection")
    snapshot("collection")

    app.tabBars.buttons["Queue"].tap()
    XCTAssertTrue(app.tabBars.buttons["Search"].waitForExistence(timeout: 5))
    app.tabBars.buttons["Search"].tap()
    XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 5))
    app.searchFields.firstMatch.tap()
    app.typeText("thoreau nature")
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
    XCTAssertFalse(row("The dispersion of seeds").exists)
    snapshot("search")
  }

  func testDeletingTheAccount() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    let account = app.buttons["Account"]
    XCTAssertTrue(account.waitForExistence(timeout: 20))
    account.tap()
    snapshot("account-menu")
    app.buttons["Delete account"].tap()

    let word = app.textFields["delete-word"]
    XCTAssertTrue(word.waitForExistence(timeout: 5))
    let delete = app.buttons["delete-account"]
    XCTAssertFalse(delete.isEnabled)
    snapshot("delete-account")
    word.tap()
    word.typeText("DELETE")
    XCTAssertTrue(delete.isEnabled)
    snapshot("delete-account-typed")
    delete.tap()

    XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 10))
    XCTAssertTrue(
      app.staticTexts["Your Skyreader account is being deleted. It takes a few minutes."].exists)
    XCTAssertTrue(word.waitForNonExistence(timeout: 5))
    snapshot("account-deleted")
  }

  func testSearchLooksInTextsHighlightsAndNotes() {
    app.launchArguments = ["--sample-library", "--home"]
    app.launch()
    let search = app.tabBars.buttons["Search"]
    XCTAssertTrue(search.waitForExistence(timeout: 20))
    search.tap()
    let field = app.searchFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    app.typeText("inhabitant")
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20), "in its text")
    XCTAssertFalse(row("How bark heals").exists)
    snapshot("search-text")
    for (words, name) in [("fain", "search-highlight"), ("begins", "search-note")] {
      field.buttons.firstMatch.tap()
      field.tap()
      field.typeText(words)
      let passage = app.buttons.matching(
        NSPredicate(format: "label BEGINSWITH 'Walking' AND label CONTAINS %@", words)
      ).firstMatch
      XCTAssertTrue(passage.waitForExistence(timeout: 5))
      snapshot(name)
    }
    field.buttons.firstMatch.tap()
    field.tap()
    field.typeText("zebra")
    let nothing = NSPredicate(format: "label CONTAINS 'zebra'")
    XCTAssertTrue(app.staticTexts.matching(nothing).firstMatch.waitForExistence(timeout: 5))
    snapshot("search-nothing")
  }

  /// What has no tab is found there, and so is what was looked for last.
  func testLookingAroundAndSearchingAgain() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    let search = app.tabBars.buttons["Search"]
    XCTAssertTrue(search.waitForExistence(timeout: 20))
    search.tap()
    let ways = app.buttons.matching(identifier: "look-around")
    XCTAssertTrue(ways.firstMatch.waitForExistence(timeout: 5))
    let field = app.searchFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "ready to type")
    XCTAssertFalse(app.buttons["recent-search"].exists)
    snapshot("look-around")

    field.typeText("bark")
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 20))
    row("How bark heals").tap()
    let page = app.webViews.firstMatch
    XCTAssertTrue(page.staticTexts.firstMatch.waitForExistence(timeout: 60))
    page.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).press(
      forDuration: 0.01,
      thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5), "back at what was found")
    snapshot("search-back")
    if #available(iOS 26.0, *) {
      XCTAssertGreaterThan(field.frame.midY, app.frame.midY, "still where the tabs were")
    }

    field.buttons.firstMatch.tap()
    let recent = app.buttons["recent-search"]
    XCTAssertTrue(recent.waitForExistence(timeout: 5))
    XCTAssertEqual(recent.label, "bark")
    snapshot("search-recent")
    ways.matching(NSPredicate(format: "label BEGINSWITH 'Find a site'")).firstMatch.tap()
    XCTAssertTrue(app.textFields["add-field"].waitForExistence(timeout: 5))
    app.navigationBars.buttons["Done"].tap()
    XCTAssertTrue(app.textFields["add-field"].waitForNonExistence(timeout: 5))
    ways.matching(NSPredicate(format: "label BEGINSWITH 'Highlights'")).firstMatch.tap()
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.tabBars.buttons["Shelf"].isSelected)
    snapshot("highlights-from-search")
  }

  func testLargeTextInTheDark() {
    app.launchArguments = [
      "--sample-library", "--dark", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityL",
    ]
    app.launch()
    showQueue()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20))
    snapshot("queue-large-dark")
    app.tabBars.buttons["Shelf"].tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 5))
    snapshot("shelf-large-dark")
    app.tabBars.buttons["Queue"].tap()
    row("Walking").tap()
    XCTAssertTrue(app.webViews.firstMatch.staticTexts.firstMatch.waitForExistence(timeout: 60))
    app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.45))
      .press(forDuration: 1)
    XCTAssertTrue(app.buttons["highlight.grow"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["highlight.remove"].isHittable)
    snapshot("selecting-large-dark")
  }
}
