import Foundation

/// How long ago something was saved, as the Queue is divided by it, or made.
public enum SaveAge: Hashable, Sendable {
  case today
  case days(Int)
  case weeks(Int)
  case months(Int)
  case overAYear

  /// Counted in whole days where the reader is, so "1 day ago" is any time yesterday.
  public init(_ saved: Date, now: Date = .now, calendar: Calendar = .current) {
    // From noon to noon: where clocks go forward at midnight, one day a year starts at 1:00.
    func noon(_ day: Date) -> Date {
      calendar.date(bySettingHour: 12, minute: 0, second: 0, of: day) ?? day
    }
    let (from, to) = (noon(saved), noon(now))
    let days = calendar.dateComponents([.day], from: from, to: to).day ?? 0
    let parts = calendar.dateComponents([.year, .month], from: from, to: to)
    if let years = parts.year, years > 0 {
      self = .overAYear
    } else if let months = parts.month, months > 0 {
      self = .months(months)
    } else if days >= 7 {
      self = .weeks(days / 7)
    } else {
      self = days > 0 ? .days(days) : .today
    }
  }

  public var title: String {
    func ago(_ count: Int, _ unit: String) -> String {
      "\(count) \(unit)\(count == 1 ? "" : "s") ago"
    }
    return switch self {
    case .today: "Today"
    case .days(let count): ago(count, "day")
    case .weeks(let count): ago(count, "week")
    case .months(let count): ago(count, "month")
    case .overAYear: "More than a year ago"
    }
  }
}

public struct SaveGroup: Identifiable {
  /// Nil for a list that isn't divided.
  public let id: SaveAge?
  public let saves: [Save]

  public init(id: SaveAge?, saves: [Save]) {
    self.id = id
    self.saves = saves
  }
}

extension [Save] {
  /// By when each was saved. They must be newest first.
  public func groupedByAge(now: Date = .now, calendar: Calendar = .current) -> [SaveGroup] {
    let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    func age(_ place: Int) -> SaveAge {
      let saved = try? format.parse(self[place].savedAt)
      return saved.map { SaveAge($0, now: now, calendar: calendar) } ?? .overAYear
    }
    var groups: [SaveGroup] = []
    var start = 0
    while start < count {
      let id = age(start)
      // Halving finds where it ends: reading the date of every save would take too long.
      var (last, next) = (start, count)
      while next - last > 1 {
        let middle = (last + next) / 2
        if age(middle) == id { last = middle } else { next = middle }
      }
      groups.append(SaveGroup(id: id, saves: Array(self[start..<next])))
      start = next
    }
    return groups
  }
}

extension [SaveGroup] {
  /// The same turned about, from newest first.
  public var oldestFirst: [SaveGroup] {
    reversed().map { SaveGroup(id: $0.id, saves: $0.saves.reversed()) }
  }
}
