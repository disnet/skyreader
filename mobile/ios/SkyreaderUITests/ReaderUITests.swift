import XCTest

/// The parts only the app can get wrong: real touches, the system's selection menu, and
/// the swipe that goes back. The page itself is tested in mobile/tests.
@MainActor
final class ReaderUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
    app.launchArguments = ["--sample-library"]
    app.launch()
  }

  override func tearDown() async throws { snapshot("end") }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func row(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  private func open(_ title: String, at number: Int = 1) {
    let row = row(title)
    XCTAssertTrue(row.waitForExistence(timeout: 20))
    row.tap()
    XCTAssertTrue(app.staticTexts["bar.position"].waitForExistence(timeout: 20))
    let laidOut = NSPredicate(format: "label BEGINSWITH 'Page \(number) of '")
    // WebKit can take most of a minute to start a page here, Safari's own too.
    expectation(for: laidOut, evaluatedWith: app.staticTexts["bar.position"])
    waitForExpectations(timeout: 60)
  }

  private var page: XCUIElement { app.webViews.firstMatch }

  private func at(_ x: Double, _ y: Double) -> XCUICoordinate {
    page.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
  }

  private func waitForPage(_ number: Int) {
    let turned = NSPredicate(format: "label BEGINSWITH 'Page \(number) of '")
    expectation(for: turned, evaluatedWith: app.staticTexts["bar.position"])
    waitForExpectations(timeout: 5)
  }

  func testHighlightFromTheMenuAndWriteANote() {
    open("Walking")
    // Held long: on a slow simulator the finger can lift before the selection is there,
    // and then iOS shows no menu until the selection is tapped.
    at(0.4, 0.45).press(forDuration: 3)
    XCTAssertTrue(app.buttons["bar.highlight"].waitForExistence(timeout: 5))
    let inMenu = app.menuItems["Note"]
    if !inMenu.waitForExistence(timeout: 5) { at(0.4, 0.45).tap() }
    XCTAssertTrue(inMenu.waitForExistence(timeout: 5), "Note is in the selection menu")
    snapshot("selecting")
    inMenu.tap()

    let note = app.textViews["note"]
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.typeText("A thought")
    snapshot("note")
    app.buttons["Save"].tap()
    XCTAssertTrue(app.staticTexts["bar.position"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["bar.position"].label.hasPrefix("Page 1 of "))

    // It's in the library now: closed and opened again, the note is there.
    app.navigationBars.buttons.element(boundBy: 0).tap()
    open("Walking")
    let marker = page.buttons["Note"].firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 5))
    marker.tap()
    XCTAssertTrue(app.buttons["A thought"].waitForExistence(timeout: 5))
  }

  func testHighlightFromTheBar() {
    open("Walking")
    // On a line, not between two paragraphs, where a tap finds no highlight.
    let passage = at(0.4, 0.53)
    passage.press(forDuration: 1)
    XCTAssertTrue(app.buttons["bar.highlight"].waitForExistence(timeout: 5))
    app.buttons["Sentence"].tap()
    snapshot("sentence")
    app.buttons["bar.highlight"].tap()
    XCTAssertTrue(app.staticTexts["bar.position"].waitForExistence(timeout: 5))
    // The passage under the finger is a highlight now.
    passage.tap()
    XCTAssertTrue(app.buttons["bar.editNote"].waitForExistence(timeout: 5))
  }

  func testSwipesTurnPagesAndTheEdgeGoesBack() {
    open("Walking")
    at(0.8, 0.5).press(forDuration: 0.01, thenDragTo: at(0.2, 0.5))
    waitForPage(2)
    at(0.8, 0.5).press(forDuration: 0.01, thenDragTo: at(0.2, 0.5))
    waitForPage(3)
    at(0.2, 0.5).press(forDuration: 0.01, thenDragTo: at(0.8, 0.5))
    waitForPage(2)
    at(0.0, 0.5).press(forDuration: 0.01, thenDragTo: at(0.9, 0.5))
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    // And it kept the place.
    open("Walking", at: 2)
  }

  func testAPictureTheAppBringsIsShown() async throws {
    open("How bark heals")
    let picture = page.images["Rings"]
    XCTAssertTrue(picture.waitForExistence(timeout: 10))
    // One that didn't come is no taller than its words.
    for _ in 0..<20 where picture.frame.height <= 100 { try await Task.sleep(for: .seconds(0.5)) }
    XCTAssertGreaterThan(picture.frame.height, 100)
    snapshot("picture")
  }

  func testArchivingClosesTheTextAndOneNotHereSaysSo() {
    open("Walking")
    snapshot("reading")
    app.buttons["Archive"].tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertFalse(row("Walking").exists)

    app.buttons["Show"].tap()
    app.buttons["Archive"].tap()
    XCTAssertTrue(row("Salt & light").waitForExistence(timeout: 5))
    row("Salt & light").tap()
    XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 5))
    snapshot("not-here")
  }
}
