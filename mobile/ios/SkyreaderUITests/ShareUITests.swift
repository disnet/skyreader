import XCTest

/// That Skyreader is in Safari's share sheet, and opens. A build for tests isn't signed, so
/// it can't reach the session: it says to sign in, whoever is.
@MainActor
final class ShareUITests: XCTestCase {
  private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")

  override func setUp() async throws { continueAfterFailure = false }

  override func tearDown() async throws {
    let shot = XCTAttachment(screenshot: safari.screenshot())
    shot.name = "share"
    shot.lifetime = .keepAlways
    add(shot)
  }

  func testSkyreaderOpensFromSafarisShareSheet() {
    // Installs it.
    XCUIApplication().launch()
    safari.launch()
    XCUIDevice.shared.system.open(URL(string: "https://example.com")!)
    // The page itself, by its title.
    XCTAssertTrue(safari.otherElements["Example Domain"].waitForExistence(timeout: 180))
    // Safari says once where its share button went.
    let tip = safari.buttons["xmark.circle.fill"]
    if tip.waitForExistence(timeout: 5) { tip.tap() }
    // Which covers the button until it has gone.
    let more = safari.buttons["More"]
    expectation(for: NSPredicate(format: "isHittable == true"), evaluatedWith: more)
    waitForExpectations(timeout: 20)
    more.tap()
    let share = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Share'")).firstMatch
    XCTAssertTrue(share.waitForExistence(timeout: 20))
    share.tap()
    let skyreader = safari.cells["Skyreader"].firstMatch
    XCTAssertTrue(skyreader.waitForExistence(timeout: 30))
    skyreader.tap()
    XCTAssertTrue(
      safari.staticTexts["Open Skyreader and sign in first."].waitForExistence(timeout: 30))
  }
}
