import XCTest

/// The parts only the app can get wrong: real touches, the bars over the page, and the
/// swipe that goes back. The page itself is tested in mobile/tests.
@MainActor
final class ReaderUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
    // And the reader's settings as they come, whatever a test before left.
    app.launchArguments = ["--sample-library", "-reader", "0"]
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
    XCTAssertTrue(position.waitForExistence(timeout: 20))
    let laidOut = NSPredicate(format: "value BEGINSWITH 'Page \(number) of '")
    // WebKit can take over a minute to start a page on CI's Macs, Safari's own too.
    expectation(for: laidOut, evaluatedWith: position)
    waitForExpectations(timeout: 120)
  }

  private var position: XCUIElement {
    app.descendants(matching: .any).matching(identifier: "position").firstMatch
  }

  /// A tap where there's no text, so no highlight either.
  private func tapThePage() { at(0.01, 0.4).tap() }

  private var page: XCUIElement { app.webViews.firstMatch }

  private func at(_ x: Double, _ y: Double) -> XCUICoordinate {
    page.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
  }

  private func waitForPage(_ number: Int) {
    let turned = NSPredicate(format: "value BEGINSWITH 'Page \(number) of '")
    expectation(for: turned, evaluatedWith: position)
    waitForExpectations(timeout: 5)
  }

  func testHighlightAndWriteANote() {
    open("Walking")
    // On a line, not between two paragraphs.
    let passage = at(0.4, 0.5)
    passage.press(forDuration: 1, thenDragTo: at(0.7, 0.55))
    // It's a highlight as soon as the finger lifts.
    let grow = app.buttons["highlight.grow"]
    XCTAssertTrue(grow.waitForExistence(timeout: 5))
    XCTAssertEqual(grow.label, "Sentence")
    snapshot("chosen")
    grow.tap()
    // The paragraph is this one sentence, so there's nothing further to grow to.
    expectation(for: NSPredicate(format: "label == 'Shrink'"), evaluatedWith: grow)
    waitForExpectations(timeout: 5)
    snapshot("sentence")
    app.buttons["highlight.note"].tap()

    let note = app.textViews["note"]
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.typeText("A thought")
    snapshot("note")
    app.buttons["Save"].tap()
    XCTAssertTrue(app.buttons["A thought"].waitForExistence(timeout: 5))

    // It's in the library now: closed and opened again, the note is there.
    tapThePage()
    XCTAssertTrue(app.buttons["A thought"].waitForNonExistence(timeout: 5))
    tapThePage()
    let back = app.navigationBars.buttons.element(boundBy: 0)
    XCTAssertTrue(back.waitForExistence(timeout: 5))
    back.tap()
    open("Walking")
    let marker = page.buttons["Note"].firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 5))
    marker.tap()
    XCTAssertTrue(app.buttons["A thought"].waitForExistence(timeout: 5))
    XCTAssertFalse(grow.exists, "only what was just chosen grows")
    snapshot("highlight")
    app.buttons["highlight.copy"].tap()
    XCTAssertTrue(app.buttons["A thought"].waitForNonExistence(timeout: 5))
    marker.tap()
    XCTAssertTrue(app.buttons["highlight.remove"].waitForExistence(timeout: 5))
    app.buttons["highlight.remove"].tap()
    XCTAssertTrue(marker.waitForNonExistence(timeout: 5))
  }

  func testALinkOffersToOpenCopyOrSave() {
    open("Walking")
    let link = page.links["taking walks"].firstMatch
    XCTAssertTrue(link.waitForExistence(timeout: 5))
    link.tap()
    let save = app.buttons["Save to Skyreader"]
    XCTAssertTrue(save.waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Copy link"].exists)
    snapshot("link")
    save.tap()
    XCTAssertTrue(save.waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Copy link"].waitForNonExistence(timeout: 5))

    link.tap()
    XCTAssertTrue(app.buttons["Open link"].waitForExistence(timeout: 5))
    app.buttons["Open link"].tap()
    // Safari's own page, over the text.
    XCTAssertTrue(app.buttons["Open link"].waitForNonExistence(timeout: 5))
    let safari = NSPredicate(format: "label IN {'Close', 'Done'} OR label CONTAINS 'example.net'")
    let sheet = app.descendants(matching: .any).matching(safari).firstMatch
    XCTAssertTrue(sheet.waitForExistence(timeout: 20), app.debugDescription)
  }

  func testATapShowsTheControlsAndTurningAPageHidesThem() {
    open("Walking")
    let archive = app.buttons["Archive"]
    XCTAssertTrue(archive.waitForNonExistence(timeout: 5))
    let frame = page.frame
    XCTAssertEqual(frame.minY, 0, "the text goes up past the clock")

    tapThePage()
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    snapshot("controls")
    XCTAssertEqual(page.frame, frame, "the page is laid out once")

    at(0.8, 0.5).press(forDuration: 0.01, thenDragTo: at(0.2, 0.5))
    XCTAssertTrue(archive.waitForNonExistence(timeout: 5))
    tapThePage()
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    tapThePage()
    XCTAssertTrue(archive.waitForNonExistence(timeout: 5))
  }

  func testFilingInCollections() {
    open("Walking")
    tapThePage()
    let collections = app.buttons["Collections"]
    XCTAssertTrue(collections.waitForExistence(timeout: 5))
    // Pulled up by the button itself, which isn't a tap on it.
    collections.press(forDuration: 0.05, thenDragTo: page)
    let trees = app.scrollViews.buttons["Trees"]
    XCTAssertTrue(trees.waitForExistence(timeout: 5))
    trees.tap()
    XCTAssertTrue(trees.isSelected)
    snapshot("collections")

    let search = app.textFields["find-collection"]
    search.tap()
    search.typeText("Walks")
    XCTAssertTrue(trees.waitForNonExistence(timeout: 5))
    snapshot("find-collection")
    app.buttons["new-collection"].tap()
    XCTAssertTrue(app.scrollViews.buttons["Walks"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.scrollViews.buttons["Walks"].isSelected)
    search.typeText("\n")

    let deeply = app.scrollViews.buttons["To read deeply"]
    XCTAssertTrue(deeply.waitForExistence(timeout: 5))
    XCTAssertGreaterThan(deeply.frame.minY, trees.frame.minY)
    deeply.press(forDuration: 1)
    let pin = app.buttons["Pin to top"]
    XCTAssertTrue(pin.waitForExistence(timeout: 5))
    snapshot("pin")
    pin.tap()
    XCTAssertTrue(pin.waitForNonExistence(timeout: 5))
    let isAbove = NSPredicate { [deeply, trees] _, _ in
      MainActor.assumeIsolated { deeply.frame.minY < trees.frame.minY }
    }
    expectation(for: isAbove, evaluatedWith: nil)
    waitForExpectations(timeout: 5)

    let grip = collections.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    let foot = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.99))
    // Pulled down, it's the bar again, and pulled further, it's gone.
    grip.press(forDuration: 0.05, thenDragTo: foot)
    XCTAssertTrue(trees.waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Archive"].exists)
    snapshot("filed")
    grip.press(forDuration: 0.05, thenDragTo: foot)
    XCTAssertTrue(app.buttons["Archive"].waitForNonExistence(timeout: 5))
  }

  func testScrollingGoesUnderTheClock() {
    open("Walking")
    tapThePage()
    app.buttons["Text"].tap()
    let scrolling = app.buttons["Scrolling"]
    XCTAssertTrue(scrolling.waitForExistence(timeout: 5))
    scrolling.tap()
    // The menu stays for more, and a tap outside it only closes it.
    at(0.1, 0.8).tap()
    page.swipeUp()
    XCTAssertTrue(app.buttons["Archive"].waitForNonExistence(timeout: 5))
    snapshot("scrolling")
    at(0.5, 0.4).press(forDuration: 0.01, thenDragTo: at(0.5, 0.6))
    XCTAssertTrue(app.buttons["Archive"].waitForExistence(timeout: 5))
    snapshot("scrolled-back")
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
    tapThePage()
    let archive = app.buttons["Archive"]
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    archive.tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertFalse(row("Walking").exists)

    app.buttons["show"].tap()
    app.buttons["Archive"].tap()
    XCTAssertTrue(row("Salt & light").waitForExistence(timeout: 5))
    row("Salt & light").tap()
    XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 5))
    snapshot("not-here")
  }
}
