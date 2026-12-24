import Foundation

/// One of the texts bundled for the test.
struct ReaderText: Identifiable, Hashable {
  let id: String
  let title: String
  let kind: String

  static let all = [
    ReaderText(id: "walking", title: "Walking", kind: "A long article"),
    ReaderText(id: "walden", title: "Walden", kind: "A whole book"),
  ]

  /// A file of the built reader page (mobile/scripts/build.mjs).
  static func bundled(_ name: String) -> String {
    guard let url = Bundle.main.url(forResource: name, withExtension: "html", subdirectory: "reader"),
      let html = try? String(contentsOf: url, encoding: .utf8)
    else { fatalError("reader/\(name).html is missing: run `npm run build` in mobile/") }
    return html
  }
}

/// What the reader has done with a text.
struct Reading: Codable {
  var highlights: [ReaderHighlight] = []
  var place: ReaderPlace?
}

/// Kept in the app's defaults: enough for a test.
enum Library {
  static func reading(_ id: String) -> Reading { load("reading.\(id)") ?? Reading() }
  static func save(_ reading: Reading, for id: String) { store(reading, "reading.\(id)") }

  static var settings: ReaderSettings {
    get { load("settings") ?? ReaderSettings() }
    set { store(newValue, "settings") }
  }

  static func reset() {
    UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier!)
  }

  private static func load<T: Decodable>(_ key: String) -> T? {
    UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }

  private static func store<T: Encodable>(_ value: T, _ key: String) {
    UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
  }
}
