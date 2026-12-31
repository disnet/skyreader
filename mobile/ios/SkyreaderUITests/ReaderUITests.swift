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
    let queue = app.tabBars.buttons["Queue"]
    XCTAssertTrue(queue.waitForExistence(timeout: 20))
    queue.tap()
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

  /// The page may be small, or hidden.
  private func onScreen(_ x: Double, _ y: Double) -> XCUICoordinate {
    app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
  }

  private func waitForPage(_ number: Int) {
    let turned = NSPredicate(format: "value BEGINSWITH 'Page \(number) of '")
    expectation(for: turned, evaluatedWith: position)
    waitForExpectations(timeout: 20)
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
    waitForExpectations(timeout: 20)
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

  /// The page folded down: a note there, several removed and put back, and the way to the text.
  func testFoldedDownToItsHighlights() {
    open("Walking")
    at(0.4, 0.5).press(forDuration: 1, thenDragTo: at(0.7, 0.55))
    XCTAssertTrue(app.buttons["highlight.grow"].waitForExistence(timeout: 5))
    tapThePage()
    XCTAssertTrue(app.buttons["highlight.grow"].waitForNonExistence(timeout: 5))
    tapThePage()
    let marker = app.buttons["highlights"]
    XCTAssertTrue(marker.waitForExistence(timeout: 5))
    XCTAssertEqual(marker.label, "1 highlight")
    snapshot("marker")
    marker.tap()

    let back = app.buttons["Back to the text"]
    XCTAssertTrue(back.waitForExistence(timeout: 5))
    let note = app.descendants(matching: .any).matching(identifier: "folded-note").firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.tap()
    note.typeText("A thought")
    snapshot("folded-note")
    app.buttons["Done"].firstMatch.tap()
    snapshot("folded")
    let crease = app.buttons.matching(NSPredicate(format: "label ENDSWITH ' words'")).firstMatch
    crease.tap()
    XCTAssertTrue(app.buttons["Fold away"].waitForExistence(timeout: 5))
    snapshot("folded-open")
    app.buttons["Fold away"].firstMatch.tap()

    app.buttons["Select"].tap()
    XCTAssertTrue(app.buttons["Remove"].waitForExistence(timeout: 5))
    let chosen = app.buttons["passage"].firstMatch
    chosen.tap()
    XCTAssertTrue(chosen.isSelected)
    snapshot("folded-select")
    app.buttons["Remove"].tap()
    XCTAssertTrue(chosen.waitForNonExistence(timeout: 5))
    app.buttons["Undo"].tap()
    XCTAssertTrue(chosen.waitForExistence(timeout: 5))
    XCTAssertEqual(note.value as? String, "A thought")

    // It opens again where it is, with what was written.
    chosen.tap()
    XCTAssertTrue(back.waitForNonExistence(timeout: 5))
    XCTAssertTrue(page.buttons["Note"].firstMatch.waitForExistence(timeout: 5))
    snapshot("unfolded")
  }

  /// The Share panel, the linkblog and Bluesky, and a highlight on Margin.
  func testSharingInPublic() {
    open("Walking")
    at(0.4, 0.5).press(forDuration: 1, thenDragTo: at(0.7, 0.55))
    XCTAssertTrue(app.buttons["highlight.grow"].waitForExistence(timeout: 5))
    tapThePage()
    XCTAssertTrue(app.buttons["highlight.grow"].waitForNonExistence(timeout: 5))
    stepBack()
    app.buttons["Share"].tap()
    let recommend = app.switches["Recommend"]
    XCTAssertTrue(recommend.waitForExistence(timeout: 5))
    XCTAssertTrue(row("Send to someone or an app").exists)
    XCTAssertEqual(recommend.value as? String, "Off")
    recommend.tap()
    expectation(for: NSPredicate(format: "value == 'On'"), evaluatedWith: recommend)
    waitForExpectations(timeout: 20)
    snapshot("share")

    row("Share to your linkblog").tap()
    let note = app.textViews["linkblog-note"]
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    note.tap()
    note.typeText("Go outside")
    snapshot("linkblog")
    app.navigationBars.buttons["Share"].tap()
    XCTAssertTrue(row("Remove from your linkblog").waitForExistence(timeout: 10))

    row("Post to Bluesky").tap()
    let quote = app.buttons["bluesky-quote"].firstMatch
    XCTAssertTrue(quote.waitForExistence(timeout: 5))
    let words = app.descendants(matching: .any).matching(identifier: "bluesky-words").firstMatch
    words.tap()
    words.typeText("Go outside")
    quote.tap()
    XCTAssertTrue(quote.isSelected)
    app.swipeUp()
    snapshot("bluesky")
    app.navigationBars.buttons["Post"].tap()
    XCTAssertTrue(app.staticTexts["Posted to Bluesky"].waitForExistence(timeout: 10))
    app.navigationBars.buttons["Done"].tap()

    app.buttons["ground-back"].tap()
    // It comes down with the ground, and a tap on its way there misses it.
    let marked = app.buttons["Highlights"].firstMatch
    var last = CGRect.null
    for _ in 0..<20 where marked.frame != last {
      last = marked.frame
      Thread.sleep(forTimeInterval: 0.3)
    }
    marked.tap()
    XCTAssertTrue(app.buttons["Select"].waitForExistence(timeout: 5))
    app.buttons["Select"].tap()
    app.buttons["passage"].firstMatch.tap()
    snapshot("select")
    app.buttons["Publish"].tap()
    let publish = app.buttons["Publish on Margin"].firstMatch
    XCTAssertTrue(publish.waitForExistence(timeout: 5))
    publish.tap()
    XCTAssertTrue(app.staticTexts["Public on Margin"].waitForExistence(timeout: 10))

    app.buttons["Select"].tap()
    app.buttons["passage"].firstMatch.tap()
    app.buttons["Make private"].tap()
    let ask = app.alerts["Skyreader needs your permission"]
    XCTAssertTrue(ask.waitForExistence(timeout: 5))
    snapshot("permission")
    ask.buttons["Not now"].tap()
    XCTAssertTrue(app.staticTexts["Public on Margin"].exists)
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

  /// The Desk: a link opens beside the page, and what's open is gone between by the strip, the
  /// cards beside the page, and the place for one more.
  func testTheDesk() throws {
    open("Walking")
    let link = page.links["sauntering"].firstMatch
    XCTAssertTrue(link.waitForExistence(timeout: 5))
    link.tap()
    let open = app.buttons["Open in Skyreader"]
    XCTAssertTrue(open.waitForExistence(timeout: 5))
    snapshot("desk-link")
    open.tap()
    let rings = page.images["Rings"].firstMatch
    XCTAssertTrue(rings.waitForExistence(timeout: 60))
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
    snapshot("desk-opened")

    // Back along the strip, at full size.
    tapThePage()
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    let left = strip.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5))
    snapshot("desk-strip")
    left.press(forDuration: 0.05, thenDragTo: left.withOffset(CGVector(dx: 240, dy: 0)))
    XCTAssertTrue(link.waitForExistence(timeout: 10))
    XCTAssertTrue(strip.exists, "still lifted")
    snapshot("desk-back")

    strip.tap()
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    let after = app.buttons["desk-after"]
    XCTAssertTrue(after.waitForExistence(timeout: 5))
    XCTAssertTrue(after.label.hasPrefix("How bark heals"), after.label)
    sleep(1)
    XCTAssertEqual(after.value as? String, "Not pinned", "going back from it hasn't kept it")
    snapshot("desk")
    // The strip's own is still there to be found, faded out.
    let archives = app.buttons.matching(identifier: "finish").allElementsBoundByIndex
    try XCTUnwrap(archives.first(where: \.isHittable)).tap()

    // The next one takes its place, still small.
    let undo = app.buttons["Undo"]
    XCTAssertTrue(undo.waitForExistence(timeout: 5))
    XCTAssertTrue(readOn.exists)
    snapshot("desk-archived")
    undo.tap()
    XCTAssertTrue(after.waitForExistence(timeout: 5))
    XCTAssertTrue(after.label.hasPrefix("How bark heals"), after.label)

    // Over to the last, and past it.
    sleep(1)
    readOn.swipeLeft()
    XCTAssertTrue(app.buttons["Find something to read"].firstMatch.waitForExistence(timeout: 5))
    sleep(1)
    readOn.swipeLeft()
    let pick = app.buttons.matching(identifier: "pick").firstMatch
    XCTAssertTrue(pick.waitForExistence(timeout: 5))
    XCTAssertTrue(pick.label.hasPrefix("A notebook"), pick.label)
    snapshot("desk-picker")
    pick.tap()
    // This one has no text, and it's on the Desk all the same.
    XCTAssertTrue(app.buttons["Open web page"].waitForExistence(timeout: 10))
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    snapshot("desk-no-text")
    strip.tap()
    XCTAssertTrue(app.buttons["desk-before"].waitForExistence(timeout: 5))
    // The pin over its foot lets it go, and keeps it again.
    let pin = app.buttons["desk-pin"]
    XCTAssertTrue(pin.waitForExistence(timeout: 5))
    XCTAssertTrue(pin.label.hasPrefix("Unpin"), pin.label)
    pin.tap()
    expectation(for: NSPredicate(format: "label BEGINSWITH 'Pin'"), evaluatedWith: pin)
    waitForExpectations(timeout: 20)
    snapshot("desk-unpinned")
    pin.tap()
    expectation(for: NSPredicate(format: "label BEGINSWITH 'Unpin'"), evaluatedWith: pin)
    waitForExpectations(timeout: 20)
    app.buttons["More"].firstMatch.tap()
    let row = app.switches["desk"]
    XCTAssertTrue(row.waitForExistence(timeout: 5))
    XCTAssertEqual(row.value as? String, "On", "what's picked is kept")
    snapshot("desk-row")
    row.tap()
    expectation(for: NSPredicate(format: "value == 'Off'"), evaluatedWith: row)
    waitForExpectations(timeout: 20)
  }

  func testATapShowsTheControlsAndTurningAPageHidesThem() {
    open("Walking")
    let archive = app.buttons["finish"]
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

  /// The page while it's small.
  private var readOn: XCUIElement { app.buttons["read-on"] }

  /// What's under the lifted page, and pulls it up.
  private var strip: XCUIElement { app.buttons["Collections and more"] }

  private func stepBack() {
    tapThePage()
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    strip.tap()
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
  }

  func testFilingInCollections() {
    open("Walking")
    tapThePage()
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    // Pulled up by the button itself, which isn't a tap on it. Not far enough, it's as it was.
    let grip = strip.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    grip.press(
      forDuration: 0.05, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: -60)),
      withVelocity: .slow, thenHoldForDuration: 0.3)
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    XCTAssertFalse(readOn.exists)
    grip.press(forDuration: 0.05, thenDragTo: at(0.5, 0.5))
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    let seeds = app.buttons["Seeds"]
    XCTAssertTrue(seeds.waitForExistence(timeout: 5))
    seeds.tap()
    XCTAssertTrue(seeds.isSelected)
    snapshot("stepped-back")

    // The row goes sideways, which isn't a pull.
    let all = app.buttons["All collections"]
    seeds.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .press(forDuration: 0.05, thenDragTo: onScreen(0, 0.72))
    XCTAssertTrue(readOn.exists)
    all.tap()
    let trees = app.buttons["Trees"]
    let search = app.textFields["find-collection"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    XCTAssertTrue(trees.waitForExistence(timeout: 5))
    trees.tap()
    XCTAssertTrue(trees.isSelected)
    snapshot("collections")

    search.tap()
    search.typeText("Walks")
    XCTAssertTrue(trees.waitForNonExistence(timeout: 5))
    snapshot("find-collection")
    app.buttons["new-collection"].tap()
    XCTAssertTrue(app.buttons["Walks"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Walks"].isSelected)
    search.typeText("\n")

    let deeply = app.buttons["To read deeply"]
    XCTAssertTrue(deeply.waitForExistence(timeout: 5))
    XCTAssertGreaterThan(deeply.frame.minY, trees.frame.minY)
    app.buttons["Pin To read deeply"].tap()
    XCTAssertTrue(app.buttons["Unpin To read deeply"].waitForExistence(timeout: 5))
    let isAbove = NSPredicate { [deeply, trees] _, _ in
      MainActor.assumeIsolated { deeply.frame.minY < trees.frame.minY }
    }
    expectation(for: isAbove, evaluatedWith: nil)
    waitForExpectations(timeout: 20)

    // Back to where it was opened from.
    app.buttons["ground-back"].tap()
    XCTAssertTrue(search.waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Walks"].isSelected)
    XCTAssertFalse(app.buttons["Edit details"].exists)
    snapshot("filed")
    // It goes back to where it was lifted, and a pull down from there puts it away.
    readOn.tap()
    XCTAssertTrue(strip.waitForExistence(timeout: 5))
    XCTAssertEqual(strip.value as? String, "Seeds, Trees, Walks")
    grip.press(forDuration: 0.05, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: 60)))
    XCTAssertTrue(strip.waitForNonExistence(timeout: 5))
    XCTAssertFalse(readOn.exists)
  }

  func testPulledFurtherThereIsTheRest() {
    open("Walking")
    stepBack()
    // Pulled up by a button, which isn't a tap on it.
    let share = app.buttons["Share"]
    let grip = share.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
    grip.press(forDuration: 0.05, thenDragTo: onScreen(0.5, 0.45))
    let details = app.buttons["Edit details"]
    XCTAssertTrue(details.waitForExistence(timeout: 5))
    XCTAssertLessThan(readOn.frame.width, 100, "the page is in the corner")
    snapshot("in-the-corner")

    row("Come back to this").tap()
    let month = app.buttons["In a month"]
    XCTAssertTrue(month.waitForExistence(timeout: 5))
    month.tap()
    XCTAssertTrue(month.isSelected)
    snapshot("come-back")
    app.buttons["Don’t bring it back"].tap()
    XCTAssertFalse(month.isSelected)
    row("Come back to this").tap()

    row("Tags").tap()
    let find = app.textFields["find-tag"]
    XCTAssertTrue(find.waitForExistence(timeout: 5))
    find.tap()
    find.typeText("classic")
    app.buttons["new-tag"].tap()
    XCTAssertTrue(app.buttons["classic"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["classic"].isSelected)
    snapshot("tags")
    find.typeText("\n")
    app.buttons["ground-back"].tap()

    XCTAssertTrue(details.waitForExistence(timeout: 5), "back to the corner")
    details.tap()
    let title = app.descendants(matching: .any).matching(identifier: "details-title").firstMatch
    XCTAssertTrue(title.waitForExistence(timeout: 5))
    title.tap()
    title.typeText("!")
    snapshot("details")
    app.buttons["Save"].tap()
    XCTAssertTrue(title.waitForNonExistence(timeout: 5))

    // Pulled down it goes back a step at a time.
    let row = details.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    row.press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: 0, dy: 250)))
    XCTAssertTrue(details.waitForNonExistence(timeout: 5))
    XCTAssertTrue(readOn.exists)
    app.buttons["More"].tap()
    let delete = app.buttons["Delete"]
    XCTAssertTrue(delete.waitForExistence(timeout: 5))
    delete.tap()
    XCTAssertTrue(self.row("How bark heals").waitForExistence(timeout: 5))
    // Its title has a "!" now, at whichever end the tap put the cursor.
    let walking = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Walking'")).firstMatch
    XCTAssertTrue(walking.waitForNonExistence(timeout: 5))
    snapshot("deleted")
    app.buttons["Undo"].tap()
    XCTAssertTrue(walking.waitForExistence(timeout: 5))
  }

  /// What to do with it, under the text's last line.
  func testTheEndOfATextHasDoneAndComeBack() {
    let row = row("How bark heals")
    XCTAssertTrue(row.waitForExistence(timeout: 20))
    row.tap()
    let done = app.buttons["end-done"]
    XCTAssertTrue(done.waitForExistence(timeout: 120))
    snapshot("end-buttons")
    app.buttons["end-come-back"].tap()
    let month = app.buttons["In a month"]
    XCTAssertTrue(month.waitForExistence(timeout: 5))
    snapshot("end-come-back")
    month.tap()
    let says = NSPredicate(format: "label BEGINSWITH 'Comes back '")
    expectation(for: says, evaluatedWith: app.buttons["end-come-back"])
    waitForExpectations(timeout: 20)
    done.tap()
    XCTAssertTrue(app.staticTexts["Done. It’s on your Shelf"].waitForExistence(timeout: 5))
    XCTAssertTrue(self.row("Walking").waitForExistence(timeout: 5))
    XCTAssertFalse(row.exists)
  }

  func testAHighlightIsSharedFromBesideIt() {
    open("Walking")
    at(0.4, 0.5).press(forDuration: 1, thenDragTo: at(0.7, 0.55))
    let share = app.buttons["highlight.share"]
    XCTAssertTrue(share.waitForExistence(timeout: 5))
    share.tap()
    XCTAssertTrue(app.buttons["Post to Bluesky"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Send to someone or an app"].exists)
    snapshot("highlight-share")
    app.buttons["Publish on Margin"].tap()
    let publish = app.sheets.buttons["Publish on Margin"].firstMatch
    XCTAssertTrue(publish.waitForExistence(timeout: 5))
    publish.tap()
    XCTAssertTrue(app.staticTexts["Public on Margin"].waitForExistence(timeout: 10))
    snapshot("highlight-public")
  }

  func testAppearanceShowsOnTheSmallPage() {
    open("Walking")
    stepBack()
    app.buttons["Appearance"].tap()
    let dark = app.buttons["Dark"]
    XCTAssertTrue(dark.waitForExistence(timeout: 5))
    app.buttons["Literata"].tap()
    app.buttons["Larger text"].tap()
    XCTAssertTrue(app.staticTexts["Text size 20"].waitForExistence(timeout: 5))
    dark.tap()
    XCTAssertTrue(dark.isSelected)
    snapshot("appearance")
    app.buttons["Automatic"].tap()
    XCTAssertTrue(readOn.exists)
    readOn.tap()
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
    snapshot("literata")
  }

  private var pageNumber: Int {
    let words = (position.value as? String)?.split(separator: " ") ?? []
    return words.count > 1 ? Int(words[1]) ?? 0 : 0
  }

  /// Read aloud, the page goes along, also once the app is off the screen.
  func testListening() {
    open("Walking")
    stepBack()
    snapshot("listen")
    app.buttons["Listen"].tap()
    let pause = app.buttons["Pause"]
    XCTAssertTrue(pause.waitForExistence(timeout: 10))
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
    snapshot("listening")
    app.buttons["Speed"].tap()
    let twice = app.buttons["2×"]
    XCTAssertTrue(twice.waitForExistence(timeout: 5))
    twice.tap()
    XCTAssertEqual(app.buttons["Speed"].value as? String, "2×")

    let forward = app.buttons["Forward 15 seconds"]
    for _ in 1...4 { forward.tap() }
    XCTAssertTrue(pause.exists)
    let turned = NSPredicate { [self] _, _ in MainActor.assumeIsolated { pageNumber > 1 } }
    expectation(for: turned, evaluatedWith: nil)
    waitForExpectations(timeout: 20)
    let number = pageNumber

    XCUIDevice.shared.press(.home)
    sleep(45)
    app.activate()
    // So that only what was read meanwhile counts, however long finding the page takes a slow Mac.
    pause.tap()
    XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 20))
    let wentOn = NSPredicate { [self] _, _ in MainActor.assumeIsolated { pageNumber > number } }
    expectation(for: wentOn, evaluatedWith: nil)
    waitForExpectations(timeout: 20)
    snapshot("listened")

    app.buttons["Stop listening"].tap()
    XCTAssertTrue(app.buttons["finish"].waitForExistence(timeout: 5))
  }

  private func scrollInsteadOfPages() {
    stepBack()
    app.buttons["Appearance"].tap()
    let scroll = app.buttons["Scroll"]
    XCTAssertTrue(scroll.waitForExistence(timeout: 5))
    scroll.tap()
    readOn.tap()
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
  }

  private var percentRead: Int {
    Int((position.value as? String ?? "").filter(\.isNumber)) ?? -1
  }

  func testScrollingGoesUnderTheClockAndCarriesOnThroughTheLift() {
    open("Walking")
    scrollInsteadOfPages()
    for _ in 0..<3 { page.swipeUp() }
    XCTAssertTrue(app.buttons["finish"].waitForNonExistence(timeout: 5))
    XCTAssertFalse(readOn.exists, "in the middle of the text, a pull up scrolls")
    snapshot("scrolling")
    let frame = page.frame
    let before = percentRead
    // One long pull back: the page lifts early in it.
    at(0.5, 0.25).press(
      forDuration: 0.01, thenDragTo: at(0.5, 0.85), withVelocity: .slow, thenHoldForDuration: 0.3)
    XCTAssertTrue(app.buttons["finish"].waitForExistence(timeout: 5))
    XCTAssertEqual(page.frame, frame, "the lift is only drawn")
    snapshot("scrolled-back")
    XCTAssertLessThanOrEqual(percentRead, before - 2, "it scrolled on")
  }

  func testAPinchStepsBackAndAFlickArchives() {
    open("Walking")
    page.pinch(withScale: 0.4, velocity: -1)
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    readOn.pinch(withScale: 2.5, velocity: 1)
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
    waitForPage(1)

    page.pinch(withScale: 0.4, velocity: -1)
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    // Not `swipeUp`: a busy Mac hands that over in two or three touches, too few to be a drag.
    onScreen(0.5, 0.45).press(forDuration: 0.01, thenDragTo: onScreen(0.5, 0.1))
    let undo = app.buttons["Undo"]
    XCTAssertTrue(undo.waitForExistence(timeout: 5))
    XCTAssertFalse(row("Walking").exists)
    snapshot("archived")
    undo.tap()
    XCTAssertTrue(row("Walking").waitForExistence(timeout: 5))
  }

  func testPullingOnAtTheEndStepsBack() {
    open("How bark heals")
    scrollInsteadOfPages()
    XCTAssertTrue(app.buttons["finish"].waitForExistence(timeout: 5))
    at(0.5, 0.7).press(forDuration: 0.01, thenDragTo: at(0.5, 0.2))
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
    snapshot("end-of-text")
    // The empty place beside it, and out of it again.
    app.buttons["desk-after"].coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap()
    let find = app.textFields["find-piece"]
    XCTAssertTrue(find.waitForExistence(timeout: 5))
    onScreen(0.03, 0.4).tap()
    XCTAssertTrue(find.waitForNonExistence(timeout: 5))
    readOn.tap()
    XCTAssertTrue(readOn.waitForNonExistence(timeout: 5))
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

  /// A PDF as printed: what's highlighted in its text is marked there, a link in it can be come
  /// back from, and it opens where it was left.
  func testAPDFsOriginalPages() {
    open("How bark heals")
    let words = page.staticTexts.matching(
      NSPredicate(format: "label CONTAINS 'Bark grows over'")
    ).firstMatch
    XCTAssertTrue(words.waitForExistence(timeout: 10))
    words.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.25)).press(
      forDuration: 1,
      thenDragTo: words.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.25)))
    let grow = app.buttons["highlight.grow"]
    XCTAssertTrue(grow.waitForExistence(timeout: 5))
    // The whole sentence, so the link in it is marked too.
    grow.tap()
    tapThePage()
    XCTAssertTrue(grow.waitForNonExistence(timeout: 5))
    stepBack()
    snapshot("original-ground")
    let original = app.buttons["Original"].firstMatch
    original.tap()

    let number = app.staticTexts["original-page"]
    func waitForNumber(_ page: Int) {
      let there = NSPredicate(format: "label == 'Page \(page) of 4'")
      expectation(for: there, evaluatedWith: number)
      waitForExpectations(timeout: 10)
    }
    XCTAssertTrue(number.waitForExistence(timeout: 10))
    waitForNumber(1)
    let backToIt = app.buttons["Back to where you were"]
    XCTAssertFalse(backToIt.exists)
    app.swipeUp(velocity: .slow)
    waitForNumber(2)
    sleep(1)
    snapshot("original-marked")
    app.buttons["Done"].tap()
    XCTAssertTrue(number.waitForNonExistence(timeout: 5))

    original.tap()
    XCTAssertTrue(number.waitForExistence(timeout: 10))
    waitForNumber(2)
    XCTAssertFalse(backToIt.exists, "it opened there")
    sleep(1)
    snapshot("original-again")
    let link = app.links.firstMatch
    XCTAssertTrue(link.waitForExistence(timeout: 5), app.debugDescription)
    link.tap()
    waitForNumber(1)
    XCTAssertTrue(backToIt.waitForExistence(timeout: 5))
    snapshot("original-link")
    backToIt.tap()
    waitForNumber(2)
    app.buttons["Done"].tap()
    XCTAssertTrue(readOn.waitForExistence(timeout: 5))
  }

  /// What a text brings with it: a footnote, a picture, and a video over its transcript.
  func testAFootnoteAPictureAndAVideo() async throws {
    app.terminate()
    app.launchArguments += ["--media"]
    app.launch()
    app.tabBars.buttons["Queue"].tap()
    open("How bark heals")
    // Neither's a button or a dialog to XCTest.
    let marker = page.descendants(matching: .any)["Footnote 1"].firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 10))
    marker.tap()
    let note = page.descendants(matching: .any)
      .matching(NSPredicate(format: "label IN {'Note 1', 'Close'}")).firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 5))
    snapshot("footnote")
    tapThePage()
    XCTAssertTrue(note.waitForNonExistence(timeout: 5))

    let picture = page.images["Rings"]
    for _ in 0..<20 where picture.frame.height <= 100 { try await Task.sleep(for: .seconds(0.5)) }
    picture.tap()
    let enlarged = app.descendants(matching: .any).matching(identifier: "enlarged").firstMatch
    XCTAssertTrue(enlarged.waitForExistence(timeout: 5))
    try await Task.sleep(for: .seconds(1))
    snapshot("enlarged")
    enlarged.doubleTap()
    try await Task.sleep(for: .seconds(1))
    snapshot("enlarged-zoomed")
    enlarged.doubleTap()
    try await Task.sleep(for: .seconds(1))
    onScreen(0.5, 0.4).press(forDuration: 0.05, thenDragTo: onScreen(0.5, 0.8))
    XCTAssertTrue(enlarged.waitForNonExistence(timeout: 5))

    page.buttons["Watch the video"].tap()
    let player = app.descendants(matching: .any).matching(identifier: "player").firstMatch
    XCTAssertTrue(player.waitForExistence(timeout: 10), app.debugDescription)
    // YouTube itself may not answer here, so this only shows whether it did.
    try await Task.sleep(for: .seconds(12))
    snapshot("video")
    onScreen(0.01, 0.6).tap()
    let close = app.buttons["Close video"]
    XCTAssertTrue(close.waitForExistence(timeout: 5))
    try await Task.sleep(for: .seconds(1))
    XCTAssertGreaterThanOrEqual(player.frame.minY, close.frame.maxY - 8)
    snapshot("video-controls")
    close.tap()
    XCTAssertTrue(player.waitForNonExistence(timeout: 5))
  }

  func testArchivingClosesTheTextAndOneNotHereSaysSo() {
    open("Walking")
    snapshot("reading")
    tapThePage()
    let archive = app.buttons["finish"]
    XCTAssertTrue(archive.waitForExistence(timeout: 5))
    archive.tap()
    XCTAssertTrue(row("How bark heals").waitForExistence(timeout: 5))
    XCTAssertFalse(row("Walking").exists)

    // Straight to where it went.
    app.buttons["Show"].tap()
    XCTAssertTrue(row("Salt & light").waitForExistence(timeout: 5))
    row("Salt & light").tap()
    XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 5))
    snapshot("not-here")
  }
}
