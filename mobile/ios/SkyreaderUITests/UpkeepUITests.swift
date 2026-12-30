import XCTest

@MainActor
final class UpkeepUITests: XCTestCase {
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

  func testSeveralAtOnceAndOnlySomeTags() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 20))
    app.buttons["show"].tap()
    app.buttons["Select"].tap()
    XCTAssertTrue(app.buttons["Select all"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["Done"].isEnabled)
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

    app.buttons["Done"].tap()
    XCTAssertTrue(row("Walking").waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Done. They’re on your Shelf"].exists)
    XCTAssertTrue(app.tabBars.buttons["Queue"].waitForExistence(timeout: 5))
    snapshot("picked-done")
    app.buttons["Undo"].tap()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))

    XCTAssertTrue(row("A notebook").exists)
    app.buttons["show"].tap()
    app.buttons["Filter by tag"].tap()
    app.buttons["woods"].tap()
    XCTAssertTrue(row("A notebook").waitForNonExistence(timeout: 5))
    XCTAssertTrue(row("How bark heals").exists)
    snapshot("filtered")
    app.buttons["Clear the tag filter"].tap()
    XCTAssertTrue(row("A notebook").waitForExistence(timeout: 5))
  }

  func testTheQueueIsSortedFromItsNameAndADeleteIsUndone() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    showQueue()
    let (first, last) = (row("Walking"), row("A notebook"))
    XCTAssertTrue(first.waitForExistence(timeout: 20))
    XCTAssertLessThan(first.frame.minY, last.frame.minY)
    app.buttons["show"].tap()
    XCTAssertTrue(app.buttons["Oldest first"].waitForExistence(timeout: 5))
    snapshot("queue-menu")
    app.buttons["Oldest first"].tap()
    for _ in 0..<10 where last.frame.minY > first.frame.minY { sleep(1) }
    XCTAssertLessThan(last.frame.minY, first.frame.minY)
    snapshot("queue-oldest")
    app.buttons["show"].tap()
    app.buttons["Newest first"].tap()

    first.press(forDuration: 1)
    let delete = app.buttons["Delete"]
    XCTAssertTrue(delete.waitForExistence(timeout: 5))
    delete.tap()
    XCTAssertTrue(app.staticTexts["Deleted"].waitForExistence(timeout: 5))
    XCTAssertTrue(first.waitForNonExistence(timeout: 5))
    snapshot("queue-deleted")
    app.buttons["Undo"].tap()
    XCTAssertTrue(first.waitForExistence(timeout: 5))
  }

  func testACollectionIsMadeOnTheShelf() {
    app.launchArguments = ["--sample-library"]
    app.launch()
    let shelf = app.tabBars.buttons["Shelf"]
    XCTAssertTrue(shelf.waitForExistence(timeout: 20))
    shelf.tap()
    XCTAssertTrue(row("Trees").waitForExistence(timeout: 20))
    let new = app.buttons["new-pile"]
    for _ in 0..<4 where !(new.exists && new.isHittable) { app.swipeUp() }
    snapshot("shelf-end")
    new.tap()
    let name = app.alerts.textFields.firstMatch
    XCTAssertTrue(name.waitForExistence(timeout: 5))
    name.typeText("Rivers")
    app.alerts.buttons["Create"].tap()
    XCTAssertTrue(app.navigationBars["Rivers"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Nothing here yet"].exists)
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(row("Rivers").waitForExistence(timeout: 5))
    snapshot("shelf-new")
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
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5), "still in the Queue")
    app.buttons["Add"].tap()
    snapshot("add")
    let link = app.textFields["add-field"]
    XCTAssertTrue(link.waitForExistence(timeout: 5))
    XCTAssertTrue(row("Choose a PDF or EPUB").exists)
    link.tap()
    link.typeText("example.net/ferns")
    XCTAssertTrue(app.staticTexts["A field guide to ferns"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["follow-link"].exists)
    snapshot("add-link")
    // The sample server takes nothing, as with no connection.
    app.buttons["read-now"].tap()
    XCTAssertTrue(app.staticTexts["address-note"].waitForExistence(timeout: 10))
    XCTAssertFalse(app.buttons["save-to-queue"].exists, "it is already")
    snapshot("add-offline")
    app.navigationBars.buttons["Done"].tap()
    XCTAssertTrue(
      app.staticTexts["Waiting to add “A field guide to ferns”."].waitForExistence(timeout: 10))
    snapshot("add-waiting")
  }
}
