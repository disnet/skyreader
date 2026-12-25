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

  @ObservationIgnored private let client: SkyreaderClient
  @ObservationIgnored private let store: LibraryStore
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
    kept = try await Task.detached { try store.load() }.value
    show()
    hasSynced = kept.cursor != nil
    isLoaded = true
  }

  /// Does it on the phone now, and at the server when there's a connection.
  public func perform(_ change: Change, at: Date = Date()) {
    let action = Action(change, at: at)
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
    while true {
      let batch = kept.queue.filter { !$0.isSent }.prefix(Self.batch).map(\.action)
      if batch.isEmpty { break }
      let results = try await client.send(batch, now: Date())
      let pairs = zip(batch, results)
      let accepted = Set(pairs.filter(\.1.ok).map(\.0.id))
      let refused = Set(batch.map(\.id)).subtracting(accepted)
      try store.settle(sent: Array(accepted), done: Array(refused))
      kept.queue.removeAll { refused.contains($0.action.id) }
      for index in kept.queue.indices where accepted.contains(kept.queue[index].action.id) {
        kept.queue[index].isSent = true
      }
      if !refused.isEmpty {
        show()
        refusal = pairs.first { !$1.ok }?.1.error ?? "Skyreader couldn’t keep that change."
      }
    }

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
