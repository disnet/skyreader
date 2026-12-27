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

  func testArchiveAndShelveWithoutAConnection() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20))
    XCTAssertTrue(row("How bark heals").exists)
    XCTAssertFalse(row("Salt & light").exists, "archived")
    XCTAssertTrue(app.staticTexts["Today"].exists)
    XCTAssertTrue(app.staticTexts["1 month ago"].exists)
    snapshot("queue")

    row("Walking").swipeRight()
    let shelve = app.buttons["Add to Shelf"]
    if shelve.waitForExistence(timeout: 2) { shelve.tap() }
    row("Walking").swipeLeft()
    let archive = app.buttons["Archive"]
    if archive.waitForExistence(timeout: 2) { archive.tap() }
    XCTAssertTrue(row("Walking").waitForNonExistence(timeout: 5))

    app.buttons["show"].tap()
    app.buttons["Archive"].tap()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
    XCTAssertTrue(row("Salt & light").exists)
    snapshot("archive")

    app.tabBars.buttons["Shelf"].tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 5))
    snapshot("shelf")
    row("Everything").tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertTrue(row("Walking").exists)
    snapshot("everything")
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

    app.tabBars.buttons["Search"].tap()
    app.searchFields.firstMatch.tap()
    app.typeText("thoreau nature")
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
    XCTAssertFalse(row("The dispersion of seeds").exists)
    snapshot("search")
  }

  func testSeveralAtOnceAndOnlySomeTags() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20))
    app.buttons["list-options"].tap()
    app.buttons["Select"].tap()
    XCTAssertTrue(app.buttons["Select all"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["Archive"].isEnabled)
    row("Walking").tap()
    row("How bark heals").tap()
    XCTAssertTrue(app.staticTexts["2 selected"].waitForExistence(timeout: 5))
    snapshot("picked")

    app.buttons["Tags"].tap()
    let sheet = app.navigationBars["Tags for 2 saves"]
    XCTAssertTrue(sheet.waitForExistence(timeout: 5))
    app.textFields["find-tag"].tap()
    app.typeText("woods")
    app.buttons["new-tag"].tap()
    XCTAssertTrue(app.buttons["woods"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["woods"].isSelected)
    snapshot("picked-tags")
    sheet.buttons["Done"].tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

    app.buttons["Archive"].tap()
    XCTAssertTrue(row("Walking").waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Archived: 2 saves"].exists)
    XCTAssertTrue(app.tabBars.buttons["Queue"].waitForExistence(timeout: 5))
    snapshot("picked-archived")
    app.buttons["Undo"].tap()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))

    XCTAssertTrue(row("A notebook").exists)
    app.buttons["list-options"].tap()
    app.buttons["Filter by tag"].tap()
    app.buttons["woods"].tap()
    XCTAssertTrue(row("A notebook").waitForNonExistence(timeout: 5))
    XCTAssertTrue(row("How bark heals").exists)
    snapshot("filtered")
    app.buttons["Clear the tag filter"].tap()
    XCTAssertTrue(row("A notebook").waitForExistence(timeout: 5))
  }

  func testCollectionsAreRenamedAndDeletedAndALinkAdded() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    let shelf = app.tabBars.buttons["Shelf"]
    XCTAssertTrue(shelf.waitForExistence(timeout: 20))
    shelf.tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 20))
    row("Trees").tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    app.buttons["list-options"].tap()
    snapshot("collection-options")
    app.buttons["Rename"].tap()
    let name = app.alerts.textFields.firstMatch
    XCTAssertTrue(name.waitForExistence(timeout: 5))
    XCTAssertEqual(name.value as? String, "Trees")
    name.typeText(" and bark")
    snapshot("collection-rename")
    app.alerts.buttons["Rename"].tap()
    XCTAssertTrue(app.navigationBars["Trees and bark"].waitForExistence(timeout: 5))

    app.buttons["list-options"].tap()
    app.buttons["Select"].tap()
    row("How bark heals").tap()
    app.buttons["Remove from collection"].tap()
    XCTAssertTrue(app.staticTexts["Nothing here yet"].waitForExistence(timeout: 5))
    app.buttons["Undo"].tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))

    app.buttons["list-options"].tap()
    app.buttons["Delete collection"].tap()
    let ask = app.staticTexts["Delete “Trees and bark”?"]
    XCTAssertTrue(ask.waitForExistence(timeout: 5))
    snapshot("collection-delete")
    app.buttons["Delete collection"].firstMatch.tap()
    XCTAssertTrue(row("Seeds").waitForExistence(timeout: 5), "back on the Shelf")
    XCTAssertFalse(row("Trees").exists)

    showQueue()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5), "still in the Library")
    app.buttons["Add"].tap()
    snapshot("add")
    app.buttons["Add a link"].tap()
    let link = app.textFields["link"]
    XCTAssertTrue(link.waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["Save"].isEnabled)
    link.typeText("example.net/ferns")
    snapshot("add-link")
    app.buttons["Save"].tap()
    XCTAssertTrue(
      app.staticTexts["Waiting to add “example.net/ferns”."].waitForExistence(timeout: 10))
    snapshot("add-waiting")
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
