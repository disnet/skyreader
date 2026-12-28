import XCTest

@testable import SkyreaderKit

final class NarrationTests: XCTestCase {
  /// The second starts after something that isn't said, and the third is in the same paragraph.
  private let narration = Narration(
    [
      .init(paragraph: 0, offset: 0, text: "One is here. Two is \u{1F600} here. "),
      .init(paragraph: 2, offset: 10, text: "Three."),
      .init(paragraph: 2, offset: 30, text: "Four is last."),
    ], total: 3)

  func testAPlaceIsAPositionAndBack() {
    for position in [0, 5, 28, 29, 34, 35, 47] {
      XCTAssertEqual(narration.position(of: narration.place(at: position)), position)
    }
    XCTAssertEqual(narration.length, 48)
    XCTAssertEqual(narration.place(at: 31), Place(paragraph: 2, offset: 12, total: 3))
    // Between two passages, or after the last.
    XCTAssertEqual(narration.position(of: Place(paragraph: 1, offset: 4, total: 3)), 29)
    XCTAssertEqual(narration.position(of: Place(paragraph: 2, offset: 20, total: 3)), 35)
    XCTAssertEqual(narration.position(of: Place(paragraph: 2, offset: 99, total: 3)), 48)
    XCTAssertEqual(narration.place(at: 48), Place(paragraph: 2, offset: 42, total: 3))
  }

  func testPiecesAreWholeSentencesAndLeaveNothingOut() {
    XCTAssertEqual(narration.piece(at: 0)?.text, "One is here. Two is \u{1F600} here. ")
    XCTAssertEqual(narration.piece(at: 20)?.start, 13, "from the start of its sentence")
    XCTAssertEqual(narration.piece(at: 29)?.text, "Three.")
    XCTAssertNil(narration.piece(at: 48))

    let sentence = "This one is some forty characters long. "
    let long = Narration(
      [.init(paragraph: 0, offset: 0, text: String(repeating: sentence, count: 30))], total: 1)
    var said = ""
    while let piece = long.piece(at: said.utf16.count) {
      XCTAssertEqual(piece.start, said.utf16.count)
      XCTAssertLessThanOrEqual(piece.text.utf16.count, Narration.pieceLength)
      said += piece.text
    }
    XCTAssertEqual(said, String(repeating: sentence, count: 30))
  }

  func testSkipsLandOnASentence() {
    XCTAssertEqual(narration.skip(from: 0, by: 15), 13)
    XCTAssertEqual(narration.skip(from: 2, by: 3), 13, "on from a long sentence, not back")
    XCTAssertEqual(narration.skip(from: 26, by: 4), 29)
    XCTAssertEqual(narration.skip(from: 32, by: -15), 13)
    XCTAssertEqual(narration.skip(from: 5, by: -15), 0)
    XCTAssertEqual(narration.skip(from: 38, by: 15), 48)
  }

  func testTextWithNoFullStopsIsCutToo() {
    for (text, start) in [(String(repeating: "and then ", count: 1000), 4500), 
      (String(repeating: "ก", count: 9000), 4400), 
      (String(repeating: "यह एक वाक्य है। ", count: 600), nil)] as [(String, Int?)]
    {
      let long = Narration([.init(paragraph: 0, offset: 0, text: text)], total: 1)
      let piece = long.piece(at: 4600)!
      XCTAssertLessThanOrEqual(piece.text.count, Narration.pieceLength)
      XCTAssertGreaterThan(piece.start, 4100)
      XCTAssertLessThanOrEqual(piece.start, 4600)
      XCTAssertLessThan(long.skip(from: 4600, by: 200), 5300)
      if let start { XCTAssertLessThan(abs(piece.start - start), 400) }
      var said = ""
      while let next = long.piece(at: said.utf16.count) { said += next.text }
      XCTAssertEqual(said, text)
    }
  }

  func testNothingToSay() {
    let empty = Narration([], total: 1)
    XCTAssertNil(empty.piece(at: 0))
    XCTAssertEqual(empty.position(of: Place(paragraph: 0, offset: 5, total: 1)), 0)
    XCTAssertEqual(empty.place(at: 0), Place(paragraph: 0, offset: 0, total: 1))
  }
}
