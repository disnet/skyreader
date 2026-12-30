import XCTest

@testable import SkyreaderKit

final class RecentSearchesTests: XCTestCase {
  func testTheLastFiveNewestFirst() {
    var recent = RecentSearches()
    for text in ["one", "two", "three", "  ", "four", "five", " Six  words\n", "TWO"] {
      recent.add(text)
    }
    XCTAssertEqual(recent.all, ["TWO", "Six words", "five", "four", "three"])
    XCTAssertEqual(RecentSearches(rawValue: recent.rawValue), recent)
    XCTAssertEqual(RecentSearches(rawValue: "").all, [])
  }

  func testAnotherReadersAreCleared() throws {
    let name = "RecentSearchesTests"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let (mine, other) = (RecentSearches.key(for: "did:a"), RecentSearches.key(for: "did:b"))
    for key in [mine, other, "home"] { defaults.set("bark", forKey: key) }
    RecentSearches.clear(except: "did:a", in: defaults)
    XCTAssertEqual(defaults.string(forKey: mine), "bark")
    XCTAssertNil(defaults.string(forKey: other))
    RecentSearches.clear(in: defaults)
    XCTAssertNil(defaults.string(forKey: mine))
    XCTAssertEqual(defaults.string(forKey: "home"), "bark")
  }
}
