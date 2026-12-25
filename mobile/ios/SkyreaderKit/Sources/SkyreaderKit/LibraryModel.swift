import Foundation
import Observation

/// The reader's library as the app shows it, and keeps it in step with the server.
///
/// What's shown is what the server last sent with everything it hasn't answered yet applied
/// on top. So the reader sees each thing they do at once, offline too, and whatever the
/// server makes of it takes its place when it comes back.
@MainActor
@Observable
public final class LibraryModel {
  public private(set) var library = Library()
  /// The copy on the phone has been read, so an empty library is one.
  public private(set) var isLoaded = false
  public private(set) var isSyncing = false
  /// The whole library has come at least once.
  public private(set) var hasSynced = false
  /// Something the reader did that couldn't be kept, in the server's words.
  public var refusal: String?
  /// The last sync's trouble, unless it was only having no connection.
  public private(set) var problem: String?
  /// The session is over.
  @ObservationIgnored public var onSignedOut: (() -> Void)?

  @ObservationIgnored let client: SkyreaderClient
  @ObservationIgnored let store: LibraryStore
  @ObservationIgnored var textVersions: [String: String] = [:]
  @ObservationIgnored var fetchingTexts: Task<Void, Never>?
  @ObservationIgnored private var kept = LibraryStore.Contents()
  @ObservationIgnored private var running: Task<Void, Never>?
  @ObservationIgnored private var isWantedAgain = false

  /// Most actions the server takes at once.
  private static let batch = 50

  public init(client: SkyreaderClient, store: LibraryStore) {
    self.client = client
    self.store = store
  }

  /// Reads the phone's copy. Before anything else.
  public func load() async throws {
    guard !isLoaded else { return }
    let store = store
    (kept, textVersions) = try await Task.detached {
      (try store.load(), try store.textVersions())
    }.value
    show()
    hasSynced = kept.isWhole
    isLoaded = true
  }

  /// Does it on the phone now, and at the server when there's a connection.
  public func perform(_ change: Change) {
    // Never before what it changes, though another device's clock, or the server's, is ahead.
    let time = max(Date().milliseconds, library.lastTime(of: change))
    let action = Action(change, at: time)
    guard library.apply(action) else { return }
    do {
      try store.enqueue(action)
    } catch {
      // Not kept, so it would be gone the next time: better to see that now.
      show()
      refusal = "Your phone couldn’t store that change. It may be out of space."
      return
    }
    kept.queue.append(.init(action: action))
    Task { await sync() }
  }

  /// Things done that the server hasn't been told.
  public var unsentCount: Int { kept.queue.count { !$0.isSent } }

  /// Sends what's waiting, then takes what changed. One at a time: asked for while one is
  /// running, it goes round again.
  public func sync() async {
    guard isLoaded else { return }
    if let running {
      isWantedAgain = true
      return await running.value
    }
    let task = Task {
      isSyncing = true
      repeat {
        isWantedAgain = false
        do {
          try await syncOnce()
          problem = nil
        } catch SkyreaderError.signedOut {
          onSignedOut?()
        } catch is URLError {
          problem = nil
        } catch {
          problem = "Couldn’t update your library."
        }
      } while isWantedAgain
      isSyncing = false
      running = nil
    }
    running = task
    await task.value
  }

  private func syncOnce() async throws {
    // Trouble with something the reader did mustn't keep what's new from them.
    var trouble: SkyreaderError?
    do {
      try await sendWaiting()
    } catch let error as SkyreaderError where error != .signedOut {
      trouble = error
    }
    try await takeChanges()
    if let trouble { throw trouble }
  }

  private func sendWaiting() async throws {
    // Those that have to wait for another time, and why.
    var held: Set<String> = []
    var trouble: SkyreaderError?
    while true {
      var batch = kept.queue.filter { !$0.isSent && !held.contains($0.action.id) }
        .prefix(Self.batch).map(\.action)
      if batch.isEmpty { break }
      for action in batch {
        guard let note = marginNote(removedBy: action) else { continue }
        do {
          try await client.deleteMarginNote(note)
        } catch SkyreaderError.http(status: 403, _) {
          // Removed here alone, Margin would bring it straight back.
          try drop([action.id])
          refusal =
            "That highlight is public on Margin, and Skyreader needs your permission to remove it there. You can do that on skyreader.app."
        } catch let error as SkyreaderError where error != .signedOut {
          held.insert(action.id)
          trouble = error
        } catch {
          throw error
        }
      }
      let left = Set(kept.queue.map(\.action.id)).subtracting(held)
      batch.removeAll { !left.contains($0.id) }
      if batch.isEmpty { continue }
      let results = try await client.send(batch, now: Date())
      let pairs = zip(batch, results)
      let accepted = Set(pairs.filter(\.1.ok).map(\.0.id))
      let refused = Set(batch.map(\.id)).subtracting(accepted)
      try store.settle(sent: Array(accepted), done: [])
      for index in kept.queue.indices where accepted.contains(kept.queue[index].action.id) {
        kept.queue[index].isSent = true
      }
      if !refused.isEmpty {
        try drop(refused)
        refusal = pairs.first { !$1.ok }?.1.error ?? "Skyreader couldn’t keep that change."
      }
    }
    if let trouble { throw trouble }
  }

  /// Things the server won't have.
  private func drop(_ ids: Set<String>) throws {
    try store.settle(sent: [], done: Array(ids))
    kept.queue.removeAll { ids.contains($0.action.id) }
    show()
  }

  /// A highlight can have a public copy on Margin, which has to go before it does: the
  /// server leaves that to the app.
  private func marginNote(removedBy action: Action) -> String? {
    guard case .highlight(let rkey, let id, nil, _) = action.change else { return nil }
    return kept.library.saves[rkey]?.highlights.first { $0["id"]?.string == id }?["marginRkey"]?
      .string
  }

  private func takeChanges() async throws {
    // The server has these, so what it sends from here on says what became of them.
    let answered = Set(kept.queue.filter(\.isSent).map(\.action.id))
    var more = true
    while more {
      let page = try await client.library(since: kept.cursor)
      try store.take(page)
      kept.library.take(page)
      kept.cursor = page.cursor
      more = page.more
      show()
    }
    hasSynced = true
    try store.dropOrphans()
    textVersions = textVersions.filter { kept.library.saves[$0.key] != nil }
    if !answered.isEmpty {
      try store.settle(sent: [], done: Array(answered))
      kept.queue.removeAll { answered.contains($0.action.id) }
      show()
    }
  }

  private func show() {
    var library = kept.library
    for queued in kept.queue { library.apply(queued.action) }
    self.library = library
  }
}
