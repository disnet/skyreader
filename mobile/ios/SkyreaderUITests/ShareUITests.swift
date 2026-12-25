import XCTest

/// That Skyreader is in Safari's share sheet, and opens. A build for tests isn't signed, so
/// it can't reach the session: it says to sign in, whoever is.
@MainActor
final class ShareUITests: XCTestCase {
  func testSkyreaderOpensFromSafarisShareSheet() async throws {
    continueAfterFailure = false
    // Installs it.
    XCUIApplication().launch()
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.launch()
    defer {
      let shot = XCTAttachment(screenshot: safari.screenshot())
      shot.name = "share"
      shot.lifetime = .keepAlways
      add(shot)
    }
    XCUIDevice.shared.system.open(URL(string: "https://example.com")!)
    XCTAssertTrue(safari.staticTexts["Example Domain"].firstMatch.waitForExistence(timeout: 60))
    let share = safari.buttons["ShareButton"]
    if !share.waitForExistence(timeout: 5) { safari.buttons["MoreMenuButton"].tap() }
    XCTAssertTrue(share.waitForExistence(timeout: 10))
    share.tap()
    let skyreader = safari.cells["Skyreader"].firstMatch
    XCTAssertTrue(skyreader.waitForExistence(timeout: 20))
    skyreader.tap()
    XCTAssertTrue(
      safari.staticTexts["Open Skyreader and sign in first."].waitForExistence(timeout: 20))
  }
}
