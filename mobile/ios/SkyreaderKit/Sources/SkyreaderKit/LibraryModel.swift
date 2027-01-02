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
  public private(set) var library = Library() {
    didSet {
      knownPosts = nil
      libraryRound += 1
    }
  }
  /// Goes up when the library may have changed, or been asked after.
  public private(set) var libraryRound = 0
  /// Which save is of which post, worked out when first asked for.
  @ObservationIgnored private var knownPosts: SavedPosts?
  /// Posts on their way to the Queue: from being saved until the library has them.
  var postsBeingSaved: Set<String> = []
  /// What the reader did to them meanwhile.
  var doneToPosts: [String: [Action]] = [:]
  /// The rkeys this phone chose for the posts saved since the app started.
  @ObservationIgnored var rkeysOfPosts: [String: String] = [:]
  /// Those whose saving was undone when it may have been too late to stop it.
  @ObservationIgnored var unwanted: Set<String> = []
  /// What pages and files on their way to the library are called, but for posts.
  public internal(set) var coming: [String] = []
  public internal(set) var isSendingFiles = false
  /// Apart from `sync`, which a long one would hold up.
  @ObservationIgnored var sendingFiles: Task<Void, Never>?
  /// Files the server had trouble with, to be tried again when the app is next opened.
  @ObservationIgnored var heldFiles: Set<String> = []
  public internal(set) var desk = Desk()
  /// The save the reader has open, which stays so when it's taken off the Desk on another device.
  @ObservationIgnored public var openPiece: String?
  /// The copy on the phone has been read, so an empty library is one.
  public private(set) var isLoaded = false
  public private(set) var isSyncing = false
  /// The whole library has come at least once.
  public private(set) var hasSynced = false
  /// Something the reader did that couldn't be kept, in the server's words.
  public var refusal: String?
  /// The last sync's trouble, unless it was only having no connection.
  public private(set) var problem: String?
  /// Goes up when pictures a list couldn't fetch for want of a connection may now be had.
  public private(set) var artRound = 0
  /// Goes up when texts have come, for the cards that show how they begin.
  public internal(set) var textRound = 0
  public internal(set) var sharing = PublicSharing()
  /// Whether Semble or Margin backs the reader's saves, so one that's deleted is gone for good.
  /// Nil when the server hasn't said since the app was last opened.
  public internal(set) var isBacked: Bool?
  /// The session is over.
  @ObservationIgnored public var onSignedOut: (() -> Void)?

  @ObservationIgnored let client: SkyreaderClient
  @ObservationIgnored let store: LibraryStore
  /// What was shared to Skyreader on this phone, and who by.
  @ObservationIgnored let shared: (outbox: Outbox, did: String)?
  /// For what isn't Skyreader's: it never sees the session.
  @ObservationIgnored let web: any HTTPTransport
  @ObservationIgnored var fetchingPictures: Task<Void, Never>?
  @ObservationIgnored var nextPictureTurn = ContinuousClock.now
  /// Pictures of saves being fetched for a list, and those that can't be had.
  @ObservationIgnored var fetchingArt: [String: Task<Picture?, Never>] = [:]
  @ObservationIgnored var missingArt: Set<String> = []
  @ObservationIgnored var isArtWaiting = false
  @ObservationIgnored var textVersions: [String: String] = [:]
  @ObservationIgnored var fetchingTexts: Task<Void, Never>?
  @ObservationIgnored var preparingSearch: Task<Bool, Never>?
  @ObservationIgnored let phoneSearch = PhoneSearch()
  /// The saves of links saved lately, by the page each goes to. Skyreader keeps a page under
  /// its own address, which a shortened link isn't.
  @ObservationIgnored var savedAs: [String: String] = [:]
  @ObservationIgnored private var kept = LibraryStore.Contents()
  /// Actions that can still be undone, by id, so they aren't sent yet. An app that's closed
  /// meanwhile sends them when it's next opened.
  @ObservationIgnored private(set) var held: Set<String> = []
  @ObservationIgnored private var running: Task<Void, Never>?
  @ObservationIgnored private var isWantedAgain = false

  /// Most actions the server takes at once.
  private static let batch = 50

  public init(
    client: SkyreaderClient, store: LibraryStore, shared: (outbox: Outbox, did: String)? = nil,
    web: (any HTTPTransport)? = nil
  ) {
    self.web = web ?? PictureSession.shared
    self.client = client
    self.store = store
    self.shared = shared
  }

  /// Reads the phone's copy. Before anything else.
  public func load() async throws {
    guard !isLoaded else { return }
    let store = store
    (kept, textVersions, desk) = try await Task.detached {
      (try store.load(), try store.textVersions(), try store.desk())
    }.value
    show()
    notePostsComing()
    hasSynced = kept.isWhole
    isLoaded = true
    if hasSynced, desk.isJoined == true { layDesk() }
  }

  /// The saves whose texts, and pictures, are kept ready.
  var toRead: [Save] { library.inbox + library.shelf.only(.done).filter(\.wantsText) }

  /// Does it on the phone now, and at the server when there's a connection.
  public func perform(_ change: Change) { perform([change]) }

  /// Answers with how many of them couldn't be done.
  @discardableResult
  public func perform(_ changes: [Change]) -> Int { changes.count - enact(changes).count }

  /// Answers with what it came to. `isHeld` keeps it from the server for now (`held`). `time` is
  /// made of when what a change is to was last changed.
  @discardableResult
  func enact(
    _ changes: [Change], isHeld: Bool = false,
    at time: ((Milliseconds) -> Milliseconds)? = nil
  ) -> [Action] {
    let now = Date().milliseconds
    // Never before what it changes, though another device's clock, or the server's, is ahead.
    let actions = library.apply(changes, at: time ?? { max(now, $0) })
    guard !actions.isEmpty else { return [] }
    do {
      try store.enqueue(actions)
    } catch {
      // Not kept, so it would be gone the next time: better to see that now.
      show()
      refusal = "Your phone couldn’t store that change. It may be out of space."
      return actions
    }
    if isHeld { held.formUnion(actions.map(\.id)) }
    kept.queue += actions.map { .init(action: $0) }
    let finished = actions.compactMap { action -> String? in
      switch action.change {
      case .archive(let rkey, true), .delete(let rkey): rkey
      default: nil
      }
    }
    if !finished.isEmpty {
      changeDesk { desk in finished.forEach { desk.take($0) } }
    }
    Task { await sync() }
    return actions
  }

  /// Answers with its id.
  public func newCollection(_ name: String) -> String {
    let id = SharedPage.newRkey()
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    perform(.createCollection(id: id, name: name, description: nil))
    return id
  }

  /// Things done that the server hasn't been told.
  public var unsentCount: Int {
    let feeds = (try? store.kept("feeds", as: [FeedChange].self)) ?? nil
    return kept.queue.count { !$0.isSent } + sharedPages.count + (feeds?.count ?? 0)
  }

  var sharedPages: [SharedPage] { shared.map { $0.outbox.pages(for: $0.did) } ?? [] }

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
          sendFiles()
          if isArtWaiting {
            isArtWaiting = false
            artRound += 1
          }
        } catch SkyreaderError.signedOut {
          onSignedOut?()
        } catch is URLError {
          problem = nil
        } catch {
          problem = "Couldn’t update what you’ve saved."
          sendFiles()
        }
      } while isWantedAgain
      notePostsComing()
      isSyncing = false
      running = nil
    }
    running = task
    await task.value
  }

  /// Only takes what changed, and throws if it can't: for what depends on how things stand at
  /// the server.
  func refresh() async throws {
    while let running { await running.value }
    let taking = Task { try await takeChanges() }
    running = Task {
      _ = try? await taking.value
      running = nil
      if isWantedAgain { await sync() }
    }
    try await taking.value
  }

  private func syncOnce() async throws {
    // Trouble with something the reader did mustn't keep what's new from them.
    var trouble: SkyreaderError?
    if changesHighlights { try await takeChanges() }
    do {
      try await sendWaiting()
    } catch let error as SkyreaderError where error != .signedOut {
      trouble = error
    }
    try await takeChanges()
    // Last, since the server may have to read each page first.
    let saved = try await saveShared()
    if !saved.isEmpty { try await takeChanges() }
    for page in sharedPages {
      guard let rkey = saved[page.rkey] else { continue }
      if let save = page.post.flatMap({ save(ofPost: $0.id, at: page.url) }) ?? library.saves[rkey]
      {
        finish(page, on: save)
        // Before this is over, which signing out waits for.
        isWantedAgain = true
      } else {
        shared?.outbox.remove(page)
      }
    }
    notePostsComing()
    for rkey in unwanted where library.saves[rkey] != nil {
      unwanted.remove(rkey)
      discard(rkey)
    }
    if let trouble { throw trouble }
  }

  /// Saves what the share sheet couldn't, and posts. Answers with the save each page became.
  private func saveShared() async throws -> [String: String] {
    var saved: [String: String] = [:]
    var refused: [String] = []
    var trouble: SkyreaderError?
    for rkey in sharedPages.filter({ $0.file == nil }).map(\.rkey) where !unwanted.contains(rkey) {
      // As it is by now.
      guard let page = sharedPages.first(where: { $0.rkey == rkey }), !page.isBeingSent else {
        continue
      }
      if let post = page.post {
        if let save = save(ofPost: post.id, at: page.url) {
          // Another device was first.
          finish(page, on: save)
          isWantedAgain = true
          continue
        }
        // The server would say it's there, and then remove it.
        if isDeleting(post.id) { continue }
      } else if let key = pageKey(page.url),
        heldDeletes.contains(where: { kept.library.saves[$0].flatMap { pageKey($0.url) } == key })
      {
        // The same for a link, while its delete can still be undone.
        continue
      }
      do {
        let (result, rkey) = try await client.deliver(page)
        // More may have been done to it since.
        let toBeFinished = sharedPages.first { $0.rkey == page.rkey && $0.then != nil }
        if case .refused(let reason) = result {
          refused.append("“\(page.article.title ?? page.url)” wasn’t saved. \(reason)")
        } else {
          saved[page.rkey] = rkey
          if let key = pageKey(page.url) { savedAs[key] = rkey }
          // It's kept until the library has the save.
          if var toBeFinished {
            toBeFinished.wasSent = true
            try? shared?.outbox.add(toBeFinished)
            continue
          }
        }
        shared?.outbox.remove(page)
      } catch let error as SkyreaderError where error != .signedOut {
        // The others may do better.
        trouble = error
      }
    }
    if !refused.isEmpty { refusal = refused.joined(separator: "\n\n") }
    if let trouble, saved.isEmpty { throw trouble }
    return saved
  }

  private func sendWaiting() async throws {
    // Those that have to wait for another time, and why.
    var stuck: Set<String> = []
    var trouble: SkyreaderError?
    while true {
      var batch = kept.queue
        .filter { !$0.isSent && !stuck.contains($0.action.id) && !held.contains($0.action.id) }
        .prefix(Self.batch).map(\.action)
      if batch.isEmpty { break }
      for action in batch {
        do {
          try await updateMargin(for: action)
        } catch SkyreaderError.http(let status, _) where [403, 502].contains(status) {
          // No permission, or refused for good. Changed here alone, the public copy would stay
          // as it was, or bring the highlight straight back.
          try drop([action.id])
          refusal =
            status == 403
            ? "That highlight is public on Margin, and Skyreader needs your permission to change it there. Under Highlights, select it and make it private, and you’ll be asked."
            : "That highlight is public on Margin, which wouldn’t take the change."
        } catch let error as SkyreaderError where error != .signedOut {
          stuck.insert(action.id)
          // Nor what was done to it since, such as undoing this.
          for later in kept.queue where later.action.change.highlight == action.change.highlight {
            stuck.insert(later.action.id)
          }
          trouble = error
        } catch {
          throw error
        }
      }
      let left = Set(kept.queue.map(\.action.id)).subtracting(stuck)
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
        // A public copy that the highlight now doesn't know of couldn't be taken down later.
        for case .highlight(_, _, let change?, let fields?) in batch.filter({
          refused.contains($0.id)
        }).map(\.change) where fields.contains("marginRkey") {
          if let note = change["marginRkey"]?.string { try? await client.deleteMarginNote(note) }
        }
        let error = pairs.first {
          // Going on from a piece pins it: one deleted elsewhere by now is nothing to tell of.
          if case .desk = $0.change { false } else { !$1.ok }
        }
        if let error { refusal = error.1.error ?? "Skyreader couldn’t keep that change." }
      }
    }
    if let trouble { throw trouble }
  }

  /// The saves whose deletes can still be undone.
  private var heldDeletes: [String] {
    kept.queue.compactMap {
      guard held.contains($0.action.id), case .delete(let rkey) = $0.action.change else {
        return nil
      }
      return rkey
    }
  }

  /// Lets go of what was held, as if it hadn't been done. False if it's too late.
  func takeBack(_ ids: Set<String>) -> Bool {
    guard ids.isSubset(of: held) else { return false }
    held.subtract(ids)
    do {
      try drop(ids)
      return true
    } catch {
      // It's still in the store, so it would be done again the next time.
      refusal = "Your phone couldn’t undo that. It may be out of space."
      return false
    }
  }

  func letGo(_ ids: Set<String>) {
    guard !held.isDisjoint(with: ids) else { return }
    held.subtract(ids)
    Task { await sync() }
  }

  /// Things the server won't have.
  private func drop(_ ids: Set<String>) throws {
    try store.settle(sent: [], done: Array(ids))
    kept.queue.removeAll { ids.contains($0.action.id) }
    show()
  }

  /// A highlight can have a public copy on Margin. The server leaves that to the app: it's
  /// taken down before the highlight is removed, and gets the note the highlight gets.
  private func updateMargin(for action: Action) async throws {
    guard case .highlight(let rkey, let id, let change, let fields) = action.change,
      let note = marginNote(of: id, in: rkey, before: action)
    else { return }
    if change == nil { return try await client.deleteMarginNote(note) }
    // As it is by now, with anything done to it since.
    guard fields?.contains("note") == true, let save = library.saves[rkey],
      let highlight = save.highlight(id).flatMap({ MarginNote($0, in: save) })
    else { return }
    try await client.updateMarginNote(note, highlight)
  }

  /// Its public copy, which may have been made since the library last came.
  private func marginNote(of id: String, in rkey: String, before action: Action) -> String? {
    var note = kept.library.saves[rkey]?.highlight(id)?["marginRkey"]?.string
    for earlier in kept.queue.prefix(while: { $0.action.id != action.id }) {
      if case .highlight(rkey, id, let change?, let fields) = earlier.action.change,
        fields?.contains("marginRkey") == true
      {
        note = change["marginRkey"]?.string
      }
    }
    return note
  }

  /// Whether what's waiting depends on what the server knows of a highlight by now: it may
  /// have been made public since the phone last heard.
  private var changesHighlights: Bool {
    kept.queue.contains {
      guard !$0.isSent, case .highlight(_, _, let change, let fields) = $0.action.change else {
        return false
      }
      return change == nil || fields?.contains("note") == true
    }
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
      if page.full { kept.isWhole = false }
      if !page.more { kept.isWhole = true }
      more = page.more
      show()
      // At once, or the next change to the Desk would undo theirs.
      if kept.isWhole, desk.isJoined == true { layDesk() }
    }
    hasSynced = true
    try store.dropOrphans()
    textVersions = textVersions.filter { kept.library.saves[$0.key] != nil }
    if !answered.isEmpty {
      try store.settle(sent: [], done: Array(answered))
      kept.queue.removeAll { answered.contains($0.action.id) }
      show()
    }
    settleDesk()
    // Only here: a library that came in part would lose the rest's.
    try store.dropPictures(notIn: Set(toRead.map(\.rkey)).union(heldDeletes))
  }

  /// Whether the save of a post is still to be deleted at the server.
  private func isDeleting(_ post: String) -> Bool {
    kept.queue.contains {
      guard !$0.isSent, case .delete(let rkey) = $0.action.change else { return false }
      return kept.library.saves[rkey]?.itemGuid == post
    }
  }

  struct SavedPosts {
    /// By the post's id.
    var ids: [String: String] = [:]
    /// By the page, for those saved as a link.
    var pages: [String: String] = [:]
  }

  var savedPosts: SavedPosts {
    // Read first, so a row that finds its answer here is still drawn again when that changes.
    let library = library
    if let knownPosts { return knownPosts }
    var posts = SavedPosts()
    // One still to read last, of two of the same.
    let saves = library.saves.values
    for save in saves.filter(\.isArchived) + saves.filter({ !$0.isArchived }) {
      if let id = save.itemGuid {
        posts.ids[id] = save.rkey
      } else if let key = pageKey(save.url) {
        posts.pages[key] = save.rkey
      }
    }
    knownPosts = posts
    return posts
  }

  private func show() {
    var library = kept.library
    for queued in kept.queue { library.apply(queued.action) }
    self.library = library
  }
}

extension Change {
  /// The highlight it's to.
  fileprivate var highlight: [String]? {
    if case .highlight(let save, let id, _, _) = self { [save, id] } else { nil }
  }
}
