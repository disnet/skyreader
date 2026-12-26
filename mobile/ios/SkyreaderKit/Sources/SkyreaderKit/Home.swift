import Foundation

/// A part of Home under the Desk.
public enum HomeSection: String, CaseIterable, Codable, Identifiable, Sendable {
  case backAgain, highlight, recentlySaved, pinned, furtherDown
  public var id: Self { self }

  /// What the app picks by itself waits until it's asked for, as on the web.
  var isOnAtFirst: Bool { self != .furtherDown }
}

/// How the reader has arranged Home. Kept on the phone alone.
public struct HomeLayout: Codable, Equatable, Sendable {
  /// Raw values, so that one from a later version of the app stays where it is.
  private var arranged: [String] = []
  /// Those switched on or off, by raw value.
  private var chosen: [String: Bool] = [:]

  public init() {}

  /// All of them. One the reader hasn't arranged yet comes after what it follows at first.
  public var order: [HomeSection] {
    var order = arranged.compactMap(HomeSection.init)
    for (index, section) in HomeSection.allCases.enumerated() where !order.contains(section) {
      let before = HomeSection.allCases[..<index].last.flatMap(order.firstIndex)
      order.insert(section, at: before.map { $0 + 1 } ?? 0)
    }
    return order
  }

  public var shown: [HomeSection] { order.filter(shows) }

  public func shows(_ section: HomeSection) -> Bool {
    chosen[section.rawValue] ?? section.isOnAtFirst
  }

  public mutating func show(_ section: HomeSection, _ isShown: Bool) {
    chosen[section.rawValue] = isShown
  }

  public mutating func arrange(_ order: [HomeSection]) { arranged = order.map(\.rawValue) }
}

/// A highlight, by the save it's in.
public struct HighlightID: Hashable, Sendable {
  public let save: String
  public let id: String

  public init(save: String, id: String) {
    self.save = save
    self.id = id
  }
}

/// What Home shows, by the web app's rules where it has the same (`HomePage.svelte`).
extension Library {
  /// Those the reader asked to see again, once their day has come, the longest waiting first.
  /// Archived ones too: coming back is the point.
  public func dueBack(now: Date = .now) -> [Save] {
    saves.values.filter { $0.isDueBack(now: now) }.sorted {
      ($0.resurfaceAt ?? 0, $0.rkey) < ($1.resurfaceAt ?? 0, $1.rkey)
    }
  }

  /// Begun and not finished, the last read first.
  public func halfRead(_ limit: Int) -> [Save] {
    Array(inbox.filter { $0.fractionUnderWay != nil }.sorted { $0.lastReadAt > $1.lastReadAt }
      .prefix(limit))
  }

  /// What was saved last, without `others`.
  public func recentlySaved(_ limit: Int, besides others: Set<String>) -> [Save] {
    Array(inbox.lazy.filter { !others.contains($0.rkey) }.prefix(limit))
  }

  /// A few from anywhere in the Queue, those never opened first, without `others`.
  public func fromFurtherDown(_ limit: Int, besides others: Set<String>) -> [Save] {
    let rest = inbox.filter { !others.contains($0.rkey) }
    let fresh = rest.filter { $0.lastReadAt == 0 }
    return Array((fresh.shuffled() + rest.filter { $0.lastReadAt > 0 }.shuffled()).prefix(limit))
  }

  public var pinnedCollections: [ShelfCollection] { orderedCollections.filter(\.pinned) }

  /// What was saved last of a collection.
  public func newest(in collection: ShelfCollection, _ limit: Int) -> [Save] {
    Array(saves(in: collection).sorted { $0.savedAt > $1.savedAt }.prefix(limit))
  }

  /// The highlight whose turn it is to be seen again, as the web app's review deck has it
  /// (`frontend/src/lib/utils/highlightReview.ts`): the one seen longest ago, or never. Those
  /// seen today, or made in the last day, come only when there's nothing else, and `last` only
  /// when it's the only one.
  public func highlightToRevisit(
    after last: HighlightID? = nil, now: Date = .now, calendar: Calendar = .current
  ) -> HighlightID? {
    let today = calendar.startOfDay(for: now).milliseconds
    let day = calendar.dateComponents([.year, .month, .day], from: now)
    let key = String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
    // How far from its turn, then the longest unseen.
    typealias Turn = (held: Int, seen: Double, score: UInt32, id: String)
    var next: (turn: Turn, id: HighlightID)?
    for save in saves.values {
      for highlight in save.highlights where highlight.canBeRevisited {
        guard let id = highlight["id"]?.string else { continue }
        let found = HighlightID(save: save.rkey, id: id)
        let seen = highlight["lastReviewedAt"]?.number
        let isNew = now.milliseconds - (highlight["createdAt"]?.number ?? 0) < 24 * 60 * 60 * 1000
        let held = found == last ? 3 : (seen ?? 0) >= today ? 2 : isNew ? 1 : 0
        let turn: Turn = (
          held, (seen ?? Self.neverSeen) + highlight.reviewShift, Self.score(key, id), id
        )
        if next.map({ turn < $0.turn }) ?? true { next = (turn, found) }
      }
    }
    return next?.id
  }

  /// So long ago that no shift takes it past one that has been seen.
  private static let neverSeen = -100 * 365 * 24 * 60 * 60 * 1000.0

  /// Another order each day, and the same all day (`dailyScore` in the web app).
  static func score(_ day: String, _ id: String) -> UInt32 {
    "\(day)\0\(id)".utf16.reduce(0x811C_9DC5) { ($0 ^ UInt32($1)) &* 0x0100_0193 }
  }
}

extension Save {
  func isDueBack(now: Date) -> Bool { resurfaceAt.map { $0 <= now.milliseconds } ?? false }

  /// How far through, once begun and until it's as good as finished.
  public var fractionUnderWay: Double? { fractionRead.flatMap { $0 < 0.97 ? $0 : nil } }
}

extension JSONValue {
  /// A highlight the reader hasn't asked not to see again, with words to show and find.
  public var canBeRevisited: Bool {
    self["reviewIntent"]?.string != "never" && self["createdAt"]?.number != nil
      && self["selector"]?["type"]?.string != nil
      && self["selector"]?["exact"]?.string?.trimmed.isEmpty == false
  }

  /// How much sooner or later than its turn the reader wants it.
  fileprivate var reviewShift: Double {
    let day = 24 * 60 * 60 * 1000.0
    return switch self["reviewIntent"]?.string {
    case "soon": -30 * day
    case "someday": 120 * day
    default: 0
    }
  }
}

extension LibraryModel {
  /// It has been opened, so it's no longer waiting to be.
  public func cameBack(_ rkey: String, now: Date = .now) {
    if library.saves[rkey]?.isDueBack(now: now) == true {
      perform(.resurface(save: rkey, at: nil))
    }
  }

  /// Seen again today, on every device.
  public func revisited(_ highlight: HighlightID, now: Date = .now) {
    edit(highlight, "lastReviewedAt", .number(now.milliseconds))
  }

  /// Nothing if it's empty.
  public func setNote(_ note: String, on highlight: HighlightID) {
    edit(highlight, "note", note.isEmpty ? nil : .string(note))
  }

  private func edit(_ id: HighlightID, _ field: String, _ value: JSONValue?) {
    guard case .object(var highlight) = library.saves[id.save]?.highlight(id.id),
      highlight[field] != value
    else { return }
    highlight[field] = value
    perform(.highlight(save: id.save, id: id.id, .object(highlight), fields: [field]))
  }
}
