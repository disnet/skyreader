import XCTest

@MainActor
final class HighlightsUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
  }

  override func tearDown() async throws { snapshot("highlights-end") }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private var position: XCUIElement {
    app.descendants(matching: .any).matching(identifier: "position").firstMatch
  }

  private func at(_ x: Double, _ y: Double) -> XCUICoordinate {
    app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
  }

  private func listed(_ words: String) -> XCUIElement {
    app.buttons.matching(identifier: "listed-highlight")
      .matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
  }

  /// WebKit can take over a minute to start a page on CI's Macs.
  private func waitForPage() {
    XCTAssertTrue(position.waitForExistence(timeout: 20))
    expectation(for: NSPredicate(format: "value BEGINSWITH 'Page '"), evaluatedWith: position)
    waitForExpectations(timeout: 120)
  }

  private func scroll(to element: XCUIElement) {
    for _ in 0..<8
    where !element.exists || !element.isHittable || element.frame.maxY > app.frame.height * 0.8 {
      at(0.5, 0.75).press(
        forDuration: 0.01, thenDragTo: at(0.5, 0.45), withVelocity: .slow,
        thenHoldForDuration: 0.1)
    }
  }

  private func openHighlights(_ more: String...) {
    app.launchArguments =
      ["--sample-library", "--home", "-reader", "0", "-highlights-sort", "newest"] + more
    app.launch()
    let all = app.buttons["See all"].firstMatch
    XCTAssertTrue(app.buttons["home-highlight"].waitForExistence(timeout: 30))
    scroll(to: all)
    all.tap()
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.tabBars.buttons["Shelf"].isSelected)
    XCTAssertTrue(app.segmentedControls.buttons["Highlights"].isSelected)
  }

  func testAPassageOpensInItsTextAndGoesBack() {
    openHighlights()
    XCTAssertTrue(app.buttons["pinned-highlight"].firstMatch.waitForExistence(timeout: 5))
    sleep(1)
    snapshot("highlights")
    let senses = listed("In my walks")
    scroll(to: senses)
    snapshot("highlights-list")
    let place = senses.frame
    senses.tap()
    waitForPage()
    sleep(1)
    snapshot("highlights-looked-at")
    at(0, 0.5).press(forDuration: 0.01, thenDragTo: at(0.9, 0.5))
    XCTAssertTrue(position.waitForNonExistence(timeout: 5))
    XCTAssertEqual(senses.frame.minY, place.minY, accuracy: 2)
  }

  func testTaggingAndRemoving() {
    openHighlights()
    let slow = app.buttons["#slow"]
    XCTAssertTrue(slow.waitForExistence(timeout: 5))
    slow.tap()
    XCTAssertTrue(listed("Bark grows").waitForExistence(timeout: 5))
    XCTAssertFalse(listed("In my walks").exists)
    snapshot("highlights-tag")
    slow.tap()

    let walks = listed("In my walks")
    XCTAssertTrue(walks.waitForExistence(timeout: 5))
    scroll(to: walks)
    walks.press(forDuration: 1)
    let tags = app.buttons["Tags…"]
    XCTAssertTrue(tags.waitForExistence(timeout: 5))
    snapshot("highlights-held")
    tags.tap()
    let field = app.textFields["find-highlight-tag"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("walks")
    app.buttons["new-highlight-tag"].tap()
    snapshot("highlights-tags")
    app.navigationBars["Tags"].buttons["Done"].tap()
    XCTAssertTrue(app.buttons["#walks"].waitForExistence(timeout: 5))

    listed("In my walks").press(forDuration: 1)
    let remove = app.buttons["Remove"]
    XCTAssertTrue(remove.waitForExistence(timeout: 5))
    remove.tap()
    let undo = app.buttons["Undo"]
    XCTAssertTrue(undo.waitForExistence(timeout: 5))
    XCTAssertFalse(listed("In my walks").exists)
    undo.tap()
    XCTAssertTrue(listed("In my walks").waitForExistence(timeout: 5))
  }

  /// The Shelf's tab opens its collections, whatever was looked at there last.
  func testTheShelfHasTwoSides() {
    openHighlights()
    let shelf = app.tabBars.buttons["Shelf"]
    app.tabBars.buttons["Queue"].tap()
    shelf.tap()
    XCTAssertTrue(app.buttons["new-pile"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["sort-highlights"].exists)
    snapshot("shelf-collections")
    app.segmentedControls.buttons["Highlights"].tap()
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
    shelf.tap()
    XCTAssertTrue(app.buttons["new-pile"].waitForExistence(timeout: 5), "from there too")
    app.segmentedControls.buttons["Highlights"].tap()
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
    app.tabBars.buttons["Queue"].tap()
    let showDone = app.buttons["show-done"]
    for _ in 0..<5 where !(showDone.exists && showDone.isHittable) { app.swipeUp() }
    showDone.tap()
    XCTAssertTrue(app.navigationBars["Everything"].waitForExistence(timeout: 5))
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(app.buttons["new-pile"].waitForExistence(timeout: 5))
  }

  func testLookingBackFromSearch() {
    openHighlights()
    app.tabBars.buttons["Search"].tap()
    let way = app.buttons.matching(identifier: "look-around")
      .matching(NSPredicate(format: "label BEGINSWITH 'Look back'")).firstMatch
    XCTAssertTrue(way.waitForExistence(timeout: 5))
    way.tap()
    let first = app.buttons.matching(identifier: "look-back-highlight").firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 5))
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
  }

  func testLookingBack() {
    openHighlights()
    app.buttons["look-back"].tap()
    let first = app.buttons.matching(identifier: "look-back-highlight").firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 5))
    XCTAssertTrue(first.label.hasPrefix("In my walks"), first.label)
    sleep(1)
    snapshot("look-back")
    // The first card's.
    let write = app.buttons.matching(identifier: "look-back-note").firstMatch
    write.tap()
    let note = app.descendants(matching: .any).matching(identifier: "folded-note").firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.typeText("A thought")
    snapshot("look-back-note")
    write.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    let done = app.buttons["look-back-done"]
    for _ in 0..<5 where !(done.exists && done.isHittable) {
      at(0.8, 0.5).press(forDuration: 0.01, thenDragTo: at(0.2, 0.5))
      sleep(1)
    }
    snapshot("look-back-end")
    done.tap()
    // All seen, so there's nothing to look back on until tomorrow.
    XCTAssertTrue(app.buttons["sort-highlights"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["look-back"].exists)
  }

  func testLargeTextInTheDark() {
    openHighlights(
      "--dark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL")
    sleep(1)
    snapshot("highlights-large-dark")
    app.swipeUp()
    snapshot("highlights-large-dark-below")
  }
}
