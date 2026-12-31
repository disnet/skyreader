import XCTest

@MainActor
final class HomeUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
  }

  override func tearDown() async throws { snapshot("home-end") }

  /// With "Walking" and "A notebook" on the Desk, or nothing.
  private func launch(hasDesk: Bool = true, _ more: String...) {
    // As they come, whatever a test before left.
    app.launchArguments =
      ["--sample-library", "--home", "-reader", "0"] + (hasDesk ? ["--desk"] : []) + more
    app.launch()
    XCTAssertTrue((hasDesk ? piece("Walking") : row("Walking")).waitForExistence(timeout: 30))
  }

  private func snapshot(_ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func piece(_ title: String) -> XCUIElement {
    app.buttons.matching(identifier: "home-piece")
      .matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  private func row(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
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

  private func swipeBack() {
    at(0, 0.5).press(forDuration: 0.01, thenDragTo: at(0.9, 0.5))
    XCTAssertTrue(position.waitForNonExistence(timeout: 5))
  }

  /// Clear of the tabs, and of what floats over them.
  private func scroll(to element: XCUIElement) {
    XCTAssertTrue(element.waitForExistence(timeout: 5))
    for _ in 0..<8 where !element.isHittable || element.frame.maxY > app.frame.height * 0.8 {
      at(0.5, 0.75).press(
        forDuration: 0.01, thenDragTo: at(0.5, 0.45), withVelocity: .slow,
        thenHoldForDuration: 0.1)
    }
  }

  func testAPageGrowsOutOfItsPlaceAndGoesBack() {
    launch()
    snapshot("home")
    piece("Walking").tap()
    waitForPage()
    let page = position.value as? String
    XCTAssertFalse(app.tabBars.buttons["Queue"].isHittable, "it’s over the tabs too")
    snapshot("home-opened")

    // Not far enough, and it stays open.
    at(0, 0.5).press(
      forDuration: 0.01, thenDragTo: at(0.2, 0.5), withVelocity: .slow, thenHoldForDuration: 0.5)
    XCTAssertTrue(position.exists)
    swipeBack()
    XCTAssertTrue(app.tabBars.buttons["Queue"].waitForExistence(timeout: 5))
    sleep(1)
    snapshot("home-back")

    // Its place was kept. The bar's button goes back too.
    piece("Walking").tap()
    waitForPage()
    XCTAssertEqual(position.value as? String, page)
    let back = app.buttons["Back"].firstMatch
    // It's there until the text is drawn, and a tap before that is lost.
    XCTAssertTrue(back.waitForNonExistence(timeout: 20))
    at(0.01, 0.4).tap()
    XCTAssertTrue(back.waitForExistence(timeout: 5))
    back.tap()
    XCTAssertTrue(position.waitForNonExistence(timeout: 5))
  }

  /// Seeing the text around a highlight isn't reading, until the reader goes on from there.
  func testAHighlightOpensInItsText() {
    launch(hasDesk: false)
    let highlight = app.buttons["home-highlight"]
    scroll(to: highlight)
    XCTAssertTrue(highlight.label.hasPrefix("In my walks"), highlight.label)
    snapshot("home-highlight")
    highlight.tap()
    waitForPage()
    sleep(1)
    snapshot("home-looked-at")
    swipeBack()
    XCTAssertFalse(piece("Walking").exists)

    // Home still knows where everything is after another tab.
    app.tabBars.buttons["Queue"].tap()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
    app.tabBars.buttons["Home"].tap()
    XCTAssertTrue(highlight.waitForExistence(timeout: 5))

    highlight.tap()
    waitForPage()
    sleep(1)
    at(0.8, 0.5).press(forDuration: 0.01, thenDragTo: at(0.2, 0.5))
    sleep(1)
    swipeBack()
    XCTAssertTrue(piece("Walking").waitForExistence(timeout: 5))

    scroll(to: app.buttons["Write a note"])
    app.buttons["Write a note"].tap()
    let note = app.descendants(matching: .any).matching(identifier: "folded-note").firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.typeText("A thought")
    snapshot("home-note")
    app.buttons["Done"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Edit note"].waitForExistence(timeout: 5))
    app.buttons["Another"].tap()
    expectation(
      for: NSPredicate(format: "label BEGINSWITH 'I wish to speak'"), evaluatedWith: highlight)
    waitForExpectations(timeout: 20)
    XCTAssertEqual(note.value as? String, "How it begins")
    sleep(1)
    highlight.tap()
    waitForPage()
    swipeBack()
  }

  /// What's opened lies loose on the Desk, and the next takes its place, unless it's kept.
  func testOneLiesLooseUntilTheNext() {
    launch(hasDesk: false)
    let keep = app.buttons["home-keep"]
    XCTAssertFalse(keep.exists)
    lookInto("Walking")
    XCTAssertTrue(piece("Walking").waitForExistence(timeout: 5))
    XCTAssertTrue(keep.waitForExistence(timeout: 5))
    sleep(1)
    snapshot("home-loose")
    lookInto("How bark heals")
    XCTAssertTrue(piece("How bark heals").waitForExistence(timeout: 5))
    XCTAssertFalse(piece("Walking").exists)

    keep.tap()
    XCTAssertTrue(keep.waitForNonExistence(timeout: 5))
    lookInto("Walking")
    XCTAssertTrue(piece("Walking").waitForExistence(timeout: 5))
    XCTAssertTrue(piece("How bark heals").exists)
    sleep(1)
    snapshot("home-loose-and-kept")

    // Off with its ×, and back.
    app.buttons["Take “Walking” off your Desk"].tap()
    XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
    XCTAssertFalse(piece("Walking").exists)
    app.buttons["Undo"].tap()
    XCTAssertTrue(piece("Walking").waitForExistence(timeout: 5))
  }

  /// From the Queue, and back to Home.
  private func lookInto(_ title: String) {
    app.tabBars.buttons["Queue"].tap()
    XCTAssertTrue(row(title).waitForExistence(timeout: 5))
    row(title).tap()
    waitForPage()
    swipeBack()
    app.tabBars.buttons["Home"].tap()
  }

  func testFindingAPieceAndPuttingOneAway() {
    launch()
    piece("Walking").swipeLeft()
    let empty = app.buttons["home-empty-place"]
    for _ in 0..<3 where !empty.isHittable { piece("A notebook").swipeLeft() }
    empty.tap()
    let pick = app.buttons.matching(identifier: "pick")
      .matching(NSPredicate(format: "label BEGINSWITH 'How bark heals'")).firstMatch
    XCTAssertTrue(pick.waitForExistence(timeout: 5))
    snapshot("home-picker")
    pick.tap()
    waitForPage()
    swipeBack()
    XCTAssertTrue(piece("How bark heals").waitForExistence(timeout: 5))
    sleep(1)
    snapshot("home-desk")

    piece("How bark heals").press(forDuration: 1)
    let archive = app.buttons["Done"].firstMatch
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    snapshot("home-held")
    archive.tap()
    // Only there for a few seconds.
    let undo = app.buttons["Undo"]
    XCTAssertTrue(undo.waitForExistence(timeout: 5))
    XCTAssertFalse(piece("How bark heals").exists)
    undo.tap()
    XCTAssertTrue(piece("How bark heals").waitForExistence(timeout: 5))

    // One that's due is due again.
    row("A notebook").press(forDuration: 1)
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    archive.tap()
    XCTAssertTrue(undo.waitForExistence(timeout: 5))
    XCTAssertFalse(app.staticTexts["Back again"].exists)
    undo.tap()
    XCTAssertTrue(app.staticTexts["Back again"].waitForExistence(timeout: 5))
  }

  /// One that's saved opens, a site is followed in Add to Skyreader, and a new one is saved.
  func testALinkInFind() {
    launch()
    let empty = app.buttons["home-empty-place"]
    let find = app.textFields["find-piece"]
    func look(for address: String) {
      // By its frame: one that's off the screen can't be asked whether it's hittable.
      for _ in 0..<4 where empty.frame.midX > app.frame.width {
        let desk = empty.frame.midY / app.frame.height
        at(0.8, desk).press(forDuration: 0.01, thenDragTo: at(0.1, desk))
        sleep(1)
      }
      empty.tap()
      XCTAssertTrue(find.waitForExistence(timeout: 5))
      type(address)
    }
    func type(_ address: String) {
      find.tap()
      find.typeText(address)
    }
    // Find is still there behind Add to Skyreader, with the same buttons further up.
    func front(_ label: String) -> XCUIElement? {
      app.buttons.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex
        .max { $0.frame.minY < $1.frame.minY }
    }
    let read = app.buttons["read-now"]
    let save = app.buttons["save-to-queue"]

    look(for: "example.net/ferns")
    XCTAssertTrue(app.staticTexts["A field guide to ferns"].waitForExistence(timeout: 10))
    XCTAssertTrue(read.exists)
    snapshot("find-link")
    save.tap()
    XCTAssertTrue(app.staticTexts["Saving to your Queue"].waitForExistence(timeout: 5))
    XCTAssertFalse(find.exists)
    snapshot("find-saved")

    look(for: "tide.example")
    let follow = app.buttons["address-follow"]
    XCTAssertTrue(follow.waitForExistence(timeout: 5))
    snapshot("find-site")
    follow.tap()
    XCTAssertTrue(app.staticTexts["Low water"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["follow"].exists)
    snapshot("find-site-follow")
    // The card is as large in a list as in Find.
    let clear = app.buttons["Clear"]
    front("Clear")?.tap()
    app.textFields["add-field"].tap()
    app.textFields["add-field"].typeText("example.net/fernsandmoss")
    XCTAssertTrue(app.staticTexts["A field guide to ferns"].waitForExistence(timeout: 10))
    sleep(1)
    snapshot("add-page")
    XCTAssertEqual(
      front("Read now")?.frame.midY ?? 0, front("Save to Queue")?.frame.midY ?? 1, accuracy: 0.5,
      "side by side")
    app.navigationBars.buttons["Done"].tap()

    // Back in Find, as it was left.
    XCTAssertTrue(find.waitForExistence(timeout: 5))
    XCTAssertTrue(app.textFields["add-field"].waitForNonExistence(timeout: 5))
    clear.tap()
    type("https://example.com/bark")
    XCTAssertTrue(read.waitForExistence(timeout: 5))
    XCTAssertFalse(save.exists)
    snapshot("find-saved-already")
    read.tap()
    waitForPage()
    swipeBack()
    XCTAssertTrue(piece("How bark heals").waitForExistence(timeout: 5))
  }

  /// By the switch itself, at the end of its row.
  private func turn(_ row: XCUIElement, to value: String) {
    let control = row.switches.firstMatch
    control.tap()
    expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: control)
    waitForExpectations(timeout: 10)
  }

  func testArranging() {
    launch()
    let arrange = app.buttons["Arrange Home"]
    for _ in 0..<4 { app.swipeUp() }
    XCTAssertTrue(arrange.waitForExistence(timeout: 5))
    let recent = app.staticTexts["Recently saved"]
    XCTAssertTrue(recent.exists)
    let seeds = app.staticTexts["Seeds"]
    XCTAssertTrue(seeds.exists)
    snapshot("home-below")
    arrange.tap()
    let hide = app.switches["home-recentlySaved"]
    XCTAssertTrue(hide.waitForExistence(timeout: 5))
    // All the way up, clear of the bottom of the screen.
    app.navigationBars["Arrange Home"].swipeUp()
    turn(hide, to: "0")
    turn(app.switches["home-collection:3kshelfcccccc"], to: "0")
    turn(app.switches["home-furtherDown"], to: "1")
    snapshot("home-arrange")
    app.navigationBars.buttons["Done"].tap()
    XCTAssertTrue(hide.waitForNonExistence(timeout: 5))
    XCTAssertFalse(recent.exists)
    XCTAssertFalse(seeds.exists)
    XCTAssertTrue(app.staticTexts["Articles I keep thinking about"].exists)
    XCTAssertTrue(app.staticTexts["From further down"].exists)
    XCTAssertTrue(app.buttons["Shuffle"].exists)
    snapshot("home-arranged")
  }

  /// A pinned collection, gone through sideways, opened from and shown whole.
  func testALaneForEachPinnedCollection() {
    launch()
    let lane = app.buttons.matching(identifier: "home-lane-collection:3kshelfbbbbbb")
    let card =
      lane
      .matching(NSPredicate(format: "label BEGINSWITH 'Walking'")).firstMatch
    let first = lane.firstMatch
    scroll(to: first)
    snapshot("home-lanes")
    // Half off the screen, it opens all the same.
    XCTAssertGreaterThan(card.frame.maxX, app.frame.width)
    app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: app.frame.width - 10, dy: card.frame.midY)).tap()
    waitForPage()
    swipeBack()
    first.swipeLeft()
    sleep(1)
    XCTAssertLessThanOrEqual(card.frame.maxX, app.frame.width)
    snapshot("home-lane-moved")
    card.tap()
    waitForPage()
    swipeBack()
    XCTAssertTrue(card.waitForExistence(timeout: 5))
    sleep(1)
    card.swipeRight()
    sleep(1)
    XCTAssertTrue(first.label.hasPrefix("A notebook"))
    app.buttons["home-sort-collection:3kshelfbbbbbb"].tap()
    app.buttons["Longest first"].tap()
    expectation(for: NSPredicate(format: "label BEGINSWITH 'The dispersion'"), evaluatedWith: first)
    waitForExpectations(timeout: 20)
    snapshot("home-lane-sorted")
    // The first two are the highlights' and what was saved lately.
    app.buttons.matching(identifier: "See all").element(boundBy: 2).tap()
    XCTAssertTrue(
      app.navigationBars["Articles I keep thinking about"].waitForExistence(timeout: 5))
    app.navigationBars.buttons.firstMatch.tap()
    XCTAssertTrue(card.waitForExistence(timeout: 5))
  }

  func testLargeTextInTheDark() {
    launch(
      "--dark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL")
    sleep(3)
    snapshot("home-large-dark")
    app.swipeUp()
    snapshot("home-large-dark-below")
    app.swipeUp()
    snapshot("home-large-dark-further")
  }
}
