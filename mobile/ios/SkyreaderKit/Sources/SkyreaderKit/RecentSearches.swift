import Foundation

/// What the reader last searched for on this phone, newest first, as one string to be kept.
public struct RecentSearches: RawRepresentable, Equatable, Sendable {
  private static let limit = 5

  public private(set) var all: [String]

  public init(_ all: [String] = []) { self.all = all }

  public init(rawValue: String) {
    all = rawValue.split(separator: "\n").prefix(Self.limit).map(String.init)
  }

  public var rawValue: String { all.joined(separator: "\n") }

  /// Puts it first, once however it was cased.
  public mutating func add(_ text: String) {
    let words = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard !words.isEmpty else { return }
    let others = all.filter { $0.lowercased() != words.lowercased() }
    all = Array(([words] + others).prefix(Self.limit))
  }

  // MARK: Where they're kept

  private static let prefix = "recent-searches:"

  public static func key(for did: String) -> String { prefix + did }

  /// Everyone's, or everyone else's.
  public static func clear(except did: String? = nil, in defaults: UserDefaults = .standard) {
    for key in defaults.dictionaryRepresentation().keys
    where key.hasPrefix(prefix) && key != did.map(Self.key) {
      defaults.removeObject(forKey: key)
    }
  }
}
