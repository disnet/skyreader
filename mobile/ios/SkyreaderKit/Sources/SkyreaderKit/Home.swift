import Foundation

/// A part of Home under the Desk.
public enum HomeSection: Hashable, Identifiable, Sendable {
  case backAgain, highlight, recentlySaved, furtherDown
  /// A pinned one's lane, by its id.
  case collection(String)
  public var id: Self { self }

  /// Those Home has at first, with a lane for each of these pinned collections.
  static func all(pinned: [String]) -> [HomeSection] {
    [.backAgain, .highlight, .recentlySaved] + pinned.map(HomeSection.collection) + [.furtherDown]
  }

  /// What the app picks by itself waits until it's asked for, as on the web.
  var isOnAtFirst: Bool { self != .furtherDown }

  /// The orders a lane can be put in, its own first. Nothing for what isn't a lane.
  public var sorts: [LaneSort] {
    switch self {
    // Only the newest are in it, so the oldest of them would say little.
    case .recentlySaved: [.newest, .shortest, .longest]
    case .collection: [.own, .newest, .oldest, .shortest, .longest]
    default: []
    }
  }
}

/// What it's kept as.
extension HomeSection: RawRepresentable {
  private static let collections = "collection:"

  public init?(rawValue: String) {
    switch rawValue {
    case "backAgain": self = .backAgain
    case "highlight": self = .highlight
    case "recentlySaved": self = .recentlySaved
    case "furtherDown": self = .furtherDown
    default:
      guard rawValue.hasPrefix(Self.collections) else { return nil }
      self = .collection(String(rawValue.dropFirst(Self.collections.count)))
    }
  }

  public var rawValue: String {
    switch self {
    case .backAgain: "backAgain"
    case .highlight: "highlight"
    case .recentlySaved: "recentlySaved"
    case .furtherDown: "furtherDown"
    case .collection(let id): Self.collections + id
    }
  }
}

public enum LaneSort: String, Sendable {
  /// The one the reader gave the collection.
  case own
  case newest, oldest, shortest, longest
}

/// How the reader has arranged Home. Kept on the phone alone.
public struct HomeLayout: Codable, Equatable, Sendable {
  /// Raw values, so that one this version of the app doesn't know does no harm.
  private var arranged: [String] = []
  /// Those switched on or off, by raw value.
  private var chosen: [String: Bool] = [:]
  /// The lanes in another order than their own, by raw value. Nil from before there were any.
  private var sorted: [String: String]?

  public init() {}

  /// All of them. One the reader hasn't arranged yet comes after what it follows at first.
  public func order(pinned: [String]) -> [HomeSection] {
    let all = HomeSection.all(pinned: pinned)
    var order = arranged.compactMap(HomeSection.init).filter(all.contains)
    for (index, section) in all.enumerated() where !order.contains(section) {
      let before = all[..<index].last.flatMap(order.firstIndex)
      order.insert(section, at: before.map { $0 + 1 } ?? 0)
    }
    return order
  }

  public func shown(pinned: [String]) -> [HomeSection] { order(pinned: pinned).filter(shows) }

  public func shows(_ section: HomeSection) -> Bool {
    chosen[section.rawValue] ?? section.isOnAtFirst
  }

  public mutating func show(_ section: HomeSection, _ isShown: Bool) {
    chosen[section.rawValue] = isShown
  }

  public mutating func arrange(_ order: [HomeSection]) { arranged = order.map(\.rawValue) }

  public func sort(of section: HomeSection) -> LaneSort {
    let kept = sorted?[section.rawValue].flatMap(LaneSort.init)
    return kept.flatMap { section.sorts.contains($0) ? $0 : nil } ?? section.sorts.first ?? .own
  }

  public mutating func sort(_ section: HomeSection, by sort: LaneSort) {
    sorted = (sorted ?? [:]).merging([section.rawValue: sort.rawValue]) { $1 }
  }
}

extension [Save] {
  /// Those with no known length come last by either.
  public func sorted(by sort: LaneSort) -> [Save] {
    switch sort {
    case .own: self
    case .newest: sorted { ($0.savedAt, $0.rkey) > ($1.savedAt, $1.rkey) }
    case .oldest: sorted { ($0.savedAt, $0.rkey) < ($1.savedAt, $1.rkey) }
    case .shortest: sorted { ($0.minutes ?? .max, $0.rkey) < ($1.minutes ?? .max, $1.rkey) }
    case .longest: sorted { ($0.minutes ?? 0, $0.rkey) > ($1.minutes ?? 0, $1.rkey) }
    }
  }
}

/// A highlight, by the save it's in.
public struct HighlightID: Hashable, Identifiable, Sendable {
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

  /// The highlight whose turn it is to be seen again, as the web app's review deck has it
  /// (`frontend/src/lib/utils/highlightReview.ts`): the one seen longest ago, or never. Those
  /// seen today, or made in the last day, come only when there's nothing else, and `last` only
  /// when it's the only one.
  public func highlightToRevisit(
    after last: HighlightID? = nil, now: Date = .now, calendar: Calendar = .current
  ) -> HighlightID? {
    var next: (turn: Turn, id: HighlightID)?
    for var found in turns(now: now, calendar: calendar) {
      if found.id == last { found.turn.held = Self.seenToday + 1 }
      if next.map({ found.turn < $0.turn }) ?? true { next = found }
    }
    return next?.id
  }

  /// How far from its turn, then the longest unseen.
  typealias Turn = (held: Int, seen: Double, score: UInt32, id: String)
  /// `held` for one seen today. One made in the last day has 1.
  static let seenToday = 2

  /// Every highlight that can come up, with when it does.
  func turns(now: Date, calendar: Calendar) -> [(turn: Turn, id: HighlightID)] {
    let today = calendar.startOfDay(for: now).milliseconds
    let day = calendar.dateComponents([.year, .month, .day], from: now)
    let key = String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
    return saves.values.flatMap { save in
      save.highlights.compactMap { highlight in
        guard highlight.canBeRevisited, let id = highlight["id"]?.string else { return nil }
        let seen = highlight["lastReviewedAt"]?.number
        let isNew = now.milliseconds - (highlight["createdAt"]?.number ?? 0) < 24 * 60 * 60 * 1000
        let held = (seen ?? 0) >= today ? Self.seenToday : isNew ? 1 : 0
        let turn: Turn = (
          held, (seen ?? Self.neverSeen) + highlight.reviewShift, Self.score(key, id), id
        )
        return (turn, HighlightID(save: save.rkey, id: id))
      }
    }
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
    self["reviewIntent"]?.string != "never" && hasWords
  }

  /// One with words to show and find.
  var hasWords: Bool {
    self["createdAt"]?.number != nil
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

  func edit(_ id: HighlightID, _ field: String, _ value: JSONValue?) {
    guard case .object(var highlight) = library.saves[id.save]?.highlight(id.id),
      highlight[field] != value
    else { return }
    highlight[field] = value
    perform(.highlight(save: id.save, id: id.id, .object(highlight), fields: [field]))
  }
}
