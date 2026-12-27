import Foundation

/// A save's details while they're being edited, as the web app's form has them
/// (`EditSavedDetails.svelte`).
public struct SaveDetails: Equatable, Sendable {
  public var title: String
  public var author: String
  /// A day: midday of it in UTC, so that it's the same one in every time zone.
  public var published: Date?
  public var description: String

  public init(_ save: Save) {
    title = save.title?.decodingEntities ?? ""
    author = save.author?.decodingEntities ?? ""
    published = save.publishedAt.flatMap(Self.midday)
    description = save.description?.decodingEntities ?? ""
  }

  /// Whether the server would take what's been changed. What came with the save can be longer.
  public func isValid(from old: SaveDetails) -> Bool {
    let (title, author) = (title.trimmed, author.trimmed)
    return (title == old.title.trimmed || (!title.isEmpty && title.utf16.count <= 500))
      && (author == old.author.trimmed || author.utf16.count <= 500)
  }

  /// Only what's no longer as it was. The server keeps that when it reads the page again.
  public func changes(from old: SaveDetails) -> [String: JSONValue] {
    var changes: [String: JSONValue] = [:]
    func note(_ field: String, _ new: String, _ old: String) {
      let new = new.trimmed
      if new != old.trimmed { changes[field] = new.isEmpty ? .null : .string(new) }
    }
    note("title", title, old.title)
    note("author", author, old.author)
    note("description", description, old.description)
    if published != old.published {
      changes["publishedAt"] =
        published.map { .string(Self.midday(of: $0).formatted(Self.iso)) } ?? .null
    }
    return changes
  }

  /// Today where the reader is, kept as any other day.
  public static func today(_ now: Date = .now, calendar: Calendar = .current) -> Date {
    midday(of: now.addingTimeInterval(Double(calendar.timeZone.secondsFromGMT(for: now))))
  }

  private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

  private static func midday(_ text: String) -> Date? {
    let date =
      (try? iso.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text))
      ?? (try? Date.ISO8601FormatStyle().year().month().day().parse(String(text.prefix(10))))
    return date.map(midday(of:))
  }

  private static func midday(of date: Date) -> Date {
    let day = 24.0 * 60 * 60
    return Date(
      timeIntervalSince1970: (date.timeIntervalSince1970 / day).rounded(.down) * day + day / 2)
  }
}

/// When a save can come back to the reader (`resurface.ts` in the web app).
public enum ComeBack: CaseIterable, Sendable {
  case twoWeeks, month, threeMonths

  /// The start of that day, so that it's waiting that morning.
  public func date(from now: Date = .now, calendar: Calendar = .current) -> Date {
    let today = calendar.startOfDay(for: now)
    let day =
      switch self {
      case .twoWeeks: calendar.date(byAdding: .day, value: 14, to: today)
      // By the calendar, and to a month's last day at most.
      case .month: calendar.date(byAdding: .month, value: 1, to: today)
      case .threeMonths: calendar.date(byAdding: .month, value: 3, to: today)
      }
    return calendar.startOfDay(for: day ?? today)
  }
}
