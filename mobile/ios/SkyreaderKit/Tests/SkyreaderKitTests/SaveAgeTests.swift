import Foundation
import XCTest

@testable import SkyreaderKit

final class SaveAgeTests: XCTestCase {
  private var seattle: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    return calendar
  }

  private func groups(_ savedAt: [String], now: String) throws -> [SaveGroup] {
    try savedAt.enumerated().map { Save.sample("\($0)", savedAt: $1) }
      .groupedByAge(now: Date(now, strategy: .iso8601), calendar: seattle)
  }

  func testTheQueueIsDividedByWhenThingsWereSaved() throws {
    let groups = try groups(
      [
        "2026-12-25T20:00:00.000Z", "2026-12-25T08:00:00.000Z",
        // Still Christmas Eve in Seattle.
        "2026-12-25T07:59:59.999Z", "2026-12-19T20:00:00.000Z", "2026-12-18T20:00:00.000Z",
        "2026-12-12T20:00:00.000Z", "2026-11-26T20:00:00.000Z", "2026-11-25T20:00:00.000Z",
        "2026-10-26T20:00:00.000Z", "2025-12-26T20:00:00.000Z", "2025-12-25T20:00:00.000Z",
        "2023-01-01T20:00:00.000Z",
      ], now: "2026-12-25T21:00:00Z")
    XCTAssertEqual(
      groups.map { $0.id!.title },
      [
        "Today", "1 day ago", "6 days ago", "1 week ago", "4 weeks ago", "1 month ago",
        "11 months ago", "More than a year ago",
      ])
    XCTAssertEqual(groups.map(\.saves.count), [2, 1, 1, 2, 1, 2, 1, 2])
  }

  func testADayWithoutAMidnightIsStillADay() throws {
    var santiago = seattle
    santiago.timeZone = TimeZone(identifier: "America/Santiago")!
    let groups = [
      Save.sample("a", savedAt: "2026-09-07T15:00:00.000Z"),
      Save.sample("b", savedAt: "2026-09-06T15:00:00.000Z"),
    ].groupedByAge(now: try Date("2026-09-07T16:00:00Z", strategy: .iso8601), calendar: santiago)
    XCTAssertEqual(groups.map(\.id), [.today, .days(1)])
  }

  func testOldestFirstTurnsTheGroupsAndWhatIsInThem() throws {
    let days = ["2026-12-25T20:00:00.000Z", "2026-12-25T19:00:00.000Z", "2026-12-24T20:00:00.000Z"]
    let groups = try groups(days, now: "2026-12-25T21:00:00Z")
    XCTAssertEqual(groups.oldestFirst.map(\.id), [.days(1), .today])
    XCTAssertEqual(groups.oldestFirst.flatMap(\.saves).map(\.savedAt), days.reversed())
  }

  func testWhatWasSavedAheadOfThePhonesClockIsFromToday() throws {
    let groups = try groups(["2026-12-27T20:00:00.000Z"], now: "2026-12-25T21:00:00Z")
    XCTAssertEqual(groups.map(\.id), [.today])
    XCTAssertTrue([Save]().groupedByAge().isEmpty)
  }
}
