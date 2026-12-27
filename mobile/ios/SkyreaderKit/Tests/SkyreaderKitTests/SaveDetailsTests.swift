import XCTest

@testable import SkyreaderKit

final class SaveDetailsTests: XCTestCase {
  func testOnlyWhatWasChangedIsSent() {
    var save = Save.sample("a", title: "Salt &amp; light")
    save.author = "Ana"
    save.publishedAt = "2026-03-04T23:30:00Z"
    let old = SaveDetails(save)
    XCTAssertEqual(old.title, "Salt & light")
    XCTAssertEqual(old.changes(from: old), [:])

    var new = old
    new.title = " Salt and light "
    new.author = " "
    XCTAssertEqual(new.changes(from: old), ["title": .string("Salt and light"), "author": .null])
    XCTAssertTrue(new.isValid(from: old))
    new.title = " "
    XCTAssertFalse(new.isValid(from: old))
  }

  func testWhatCameTooLongStaysUntilChanged() {
    var save = Save.sample("a")
    save.title = nil
    save.author = String(repeating: "Ana; ", count: 150)
    let old = SaveDetails(save)
    var new = old
    new.description = "Many hands"
    XCTAssertTrue(new.isValid(from: old))
    XCTAssertEqual(new.changes(from: old), ["description": .string("Many hands")])
    // Counted as the server does.
    new.author = String(repeating: "🌲", count: 251)
    XCTAssertFalse(new.isValid(from: old))
  }

  func testTodayIsTheReadersOwn() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    // 6 in the evening of March 4, already the 5th in UTC.
    let evening = Date(timeIntervalSince1970: 1_772_676_000)
    XCTAssertEqual(
      SaveDetails.today(evening, calendar: calendar), Date(timeIntervalSince1970: 1_772_625_600))
  }

  func testADayIsTheSameOneEverywhere() {
    var save = Save.sample("a")
    let days = ["2026-03-04T23:30:00Z", "2026-03-04T00:00:00.000Z", "2026-03-04"].map {
      save.publishedAt = $0
      return SaveDetails(save).published
    }
    let midday = Date(timeIntervalSince1970: 1_772_625_600)
    XCTAssertEqual(days, [midday, midday, midday])
    save.publishedAt = "soon"
    XCTAssertNil(SaveDetails(save).published)

    let old = SaveDetails(save)
    var new = old
    new.published = midday.addingTimeInterval(3600)
    XCTAssertEqual(new.changes(from: old), ["publishedAt": .string("2026-03-04T12:00:00.000Z")])
    XCTAssertEqual(old.changes(from: new), ["publishedAt": .null])
  }

  func testComingBackIsAtTheStartOfADay() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    func day(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0) -> Date {
      calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
    }
    let now = day(2026, 11, 28, 21)
    XCTAssertEqual(
      ComeBack.allCases.map { $0.date(from: now, calendar: calendar) },
      [day(2026, 12, 12), day(2026, 12, 28), day(2027, 2, 28)])
    XCTAssertEqual(
      ComeBack.month.date(from: day(2027, 1, 31, 9), calendar: calendar), day(2027, 2, 28))
  }
}
