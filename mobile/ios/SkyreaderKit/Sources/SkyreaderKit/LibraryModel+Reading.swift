import Foundation

/// Where the reader is in a text: a paragraph, counted as the web app counts them, and a
/// character in it.
public struct Place: Codable, Hashable, Sendable {
  public var paragraph: Int
  public var offset: Int
  public var total: Int

  public init(paragraph: Int, offset: Int, total: Int) {
    self.paragraph = paragraph
    self.offset = offset
    self.total = total
  }
}

/// A place to the letter, which only this phone keeps, beside what the library said when it was
/// noted. If the library says something else now, the reader has read on elsewhere since.
struct KeptPlace: Codable, Sendable {
  var place: Place
  var paragraphIndex: Int?
  var totalParagraphs: Int?
}

public enum SaveText: Equatable, Sendable {
  case html(String)
  /// There's none: a link that couldn't be read, or a book known by its highlights.
  case none
  /// It isn't on the phone, and can't be fetched now.
  case unreachable
}

extension Save {
  /// Changes when the text may have.
  var textVersion: String { updatedAt ?? "" }

  /// What's still to be read, and what's there to come back to (books, PDFs, what's in a collection
  /// or kept by hand: `shelved`), is on the phone. The rest of what's done comes when it's opened.
  var wantsText: Bool { !isArchived || shelved }
}

// MARK: Texts

extension LibraryModel {
  /// Small enough that one answer isn't many megabytes. A book or PDF goes alone.
  private static let textBatch = 20

  /// Fetches the texts that should be on the phone and aren't, or have changed. Called once
  /// more while it runs, it only waits.
  public func fetchTexts() async {
    guard isLoaded, hasSynced else { return }
    if let fetchingTexts { return await fetchingTexts.value }
    let task = Task {
      defer { fetchingTexts = nil }
      var asked: Set<String> = []
      // One that can't be had mustn't keep the rest away: what fails together is asked for
      // one by one.
      var alone: Set<String> = []
      var failures = 0
      while true {
        // Afresh each time: the library may have changed.
        let missing = toRead.filter {
          !asked.contains($0.rkey) && textVersions[$0.rkey] != $0.textVersion
        }
        guard let first = missing.first else { return }
        func goesAlone(_ save: Save) -> Bool {
          save.kind != .article || alone.contains(save.rkey)
        }
        let batch =
          goesAlone(first)
          ? [first] : Array(missing.lazy.filter { !goesAlone($0) }.prefix(Self.textBatch))
        do {
          try await fetchText(of: batch)
          asked.formUnion(batch.map(\.rkey))
        } catch let error as SkyreaderError where error != .signedOut {
          if batch.count > 1 {
            alone.formUnion(batch.map(\.rkey))
          } else {
            asked.insert(first.rkey)
            failures += 1
          }
          // Trouble at the server, by the look of it: the next sync asks again.
          if failures == 3 { return }
        } catch {
          return
        }
      }
    }
    fetchingTexts = task
    await task.value
  }

  /// The text to read: the phone's own if it's there, whatever its age.
  public func text(of save: Save) async -> SaveText {
    if let html = await keptText(of: save.rkey) {
      // For the next time, if there's a newer one.
      if textVersions[save.rkey] != save.textVersion { Task { try? await fetchText(of: [save]) } }
      return html
    }
    do {
      try await fetchText(of: [save], extracting: true)
      return await keptText(of: save.rkey) ?? .none
    } catch {
      return textVersions[save.rkey] == save.textVersion ? .none : .unreachable
    }
  }

  func keptText(of rkey: String) async -> SaveText? {
    let store = store
    let html = await Task.detached { try? store.text(of: rkey) }.value
    guard let html, !html.trimmed.isEmpty else { return nil }
    return .html(html)
  }

  private func fetchText(of saves: [Save], extracting: Bool = false) async throws {
    let texts = try await client.texts(of: saves.map(\.rkey), extracting: extracting)
    let store = store
    // Those the server doesn't name are gone, and the next sync says so.
    let answered = saves.filter { texts[$0.rkey] != nil }
    try await Task.detached {
      for save in answered {
        try store.keep(texts[save.rkey] ?? nil, version: save.textVersion, of: save.rkey)
      }
    }.value
    for save in answered { textVersions[save.rkey] = save.textVersion }
    textRound += 1
  }
}

// MARK: Places

extension LibraryModel {
  /// Where to open a save: to the letter if it was last read on this phone.
  public func place(in rkey: String) -> Place? {
    let progress = library.saves[rkey]?.progress
    if let kept = try? store.place(in: rkey), kept.paragraphIndex == progress?.paragraphIndex,
      kept.totalParagraphs == progress?.totalParagraphs
    {
      return kept.place
    }
    return progress.flatMap {
      $0.totalParagraphs > 0
        ? Place(paragraph: max(0, $0.paragraphIndex), offset: 0, total: $0.totalParagraphs) : nil
    }
  }

  /// Notes a place on the phone alone, as often as it moves.
  public func keep(_ place: Place, in rkey: String) {
    let progress = library.saves[rkey]?.progress
    try? store.keep(
      KeptPlace(
        place: place, paragraphIndex: progress?.paragraphIndex,
        totalParagraphs: progress?.totalParagraphs), in: rkey)
  }

  /// Tells the reader's other devices, as they close a text or leave the app. At the end, the
  /// whole of it is read, though the top of the last screen is some way before that.
  public func share(_ place: Place, isAtEnd: Bool, in rkey: String) {
    guard let save = library.saves[rkey], place.total > 0 else { return }
    let index = isAtEnd ? place.total - 1 : place.paragraph
    if save.progress?.paragraphIndex != index || save.progress?.totalParagraphs != place.total {
      perform(.progress(save: rkey, paragraphIndex: index, totalParagraphs: place.total))
    }
    keep(place, in: rkey)
  }
}

// MARK: Readings

extension LibraryModel {
  /// Whether opening it now would, as far as the phone knows.
  public func isNewReading(_ rkey: String, at now: Date = Date()) -> Bool {
    library.saves[rkey]?.newReadings(openedAt: now.milliseconds).isEmpty == false
  }

  /// Counts opening a save, as the web app does (`frontend/src/lib/utils/readings.ts`): after
  /// two weeks with nothing done in it, it's being read again. True if so.
  @discardableResult
  public func beginReading(_ rkey: String, at now: Date = Date()) -> Bool {
    guard let save = library.saves[rkey] else { return false }
    let starts = save.newReadings(openedAt: now.milliseconds)
    for start in starts { perform(.reading(save: rkey, startedAt: start)) }
    return !starts.isEmpty
  }
}

extension Save {
  /// The first reading too, if it was never noted.
  func newReadings(openedAt now: Milliseconds) -> [Milliseconds] {
    // A book is read over many sittings.
    guard contentType != "epub" else { return [] }
    var activity = [progress?.lastReadAt, pdfPlace?["lastReadAt"]?.number].compactMap { $0 }
    for highlight in highlights {
      if let made = highlight["createdAt"]?.number { activity.append(made) }
      if case .array(let again) = highlight["rereadAt"] { activity += again.compactMap(\.number) }
    }
    activity.removeAll { $0 <= 0 || $0 >= now }
    guard let first = activity.min(), let last = activity.max(),
      now - max(last, readings.last ?? 0) >= readingGap
    else { return [] }
    return readings.isEmpty ? [first, now] : [now]
  }
}
