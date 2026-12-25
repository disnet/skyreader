import XCTest

@testable import SkyreaderKit

final class ScrollTurnsTests: XCTestCase {
  func testTheWayIsSaidOnceItsMeant() {
    var turns = ScrollTurns()
    turns.rest(at: 500)
    XCTAssertNil(turns.move(to: 510))
    XCTAssertEqual(turns.move(to: 515), .down)
    XCTAssertNil(turns.move(to: 490))
    XCTAssertEqual(turns.move(to: 470), .up)
    // From where it turned, not from the start.
    XCTAssertNil(turns.move(to: 480))
    XCTAssertEqual(turns.move(to: 485), .down)
  }

  func testBeingPutSomewhereIsNoWay() {
    var turns = ScrollTurns()
    XCTAssertNil(turns.move(to: 10))
    turns.rest(at: 900)
    XCTAssertNil(turns.move(to: 905))
    XCTAssertNil(turns.move(to: 880))
  }
}
