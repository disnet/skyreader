import Foundation
import Observation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The sites the reader follows, with their latest posts. Like the library, the page is what the
/// server last sent, kept on the phone, with what the reader did since on top.
@MainActor
@Observable
public final class FeedsModel {
  public private(set) var sites: [Site] = []
  /// They have come at least once.
  public private(set) var hasSites = false
  /// The phone's copy has been read.
  public private(set) var isLoaded = false
  public private(set) var isFetching = false
  /// The last fetch's trouble, unless it was only having no connection.
  public private(set) var problem: String?
  public private(set) var visit = FeedsVisit()

  @ObservationIgnored public let library: LibraryModel
  @ObservationIgnored private var fetched: [Site] = []
  /// Oldest first.
  @ObservationIgnored private var queue: [FeedChange] = []
  /// Before the reader looked just now.
  @ObservationIgnored private var visitBefore = FeedsVisit()
  @ObservationIgnored private var running: Task<Void, Never>?
  @ObservationIgnored private var isSendWanted = false
  @ObservationIgnored private var isFetchWanted = false
  @ObservationIgnored private var texts: [String: String] = [:]
  /// When the sites last came.
  @ObservationIgnored public private(set) var fetchedAt: Date?

  private var client: SkyreaderClient { library.client }
  private var store: LibraryStore { library.store }

  public init(library: LibraryModel) { self.library = library }

  /// Reads the phone's copy.
  public func load() async {
    guard !isLoaded else { return }
    let store = store
    let kept = await Task.detached {
      (
        try? store.kept("sites", as: [Site].self), try? store.kept("feeds", as: [FeedChange].self),
        try? store.kept("visit", as: FeedsVisit.self)
      )
    }.value
    guard !isLoaded else { return }
    fetched = (kept.0 ?? nil) ?? []
    hasSites = (kept.0 ?? nil) != nil
    // Nothing can have been done before the page was there.
    queue = (kept.1 ?? nil) ?? []
    visit = (kept.2 ?? nil) ?? FeedsVisit()
    visitBefore = visit
    show()
    isLoaded = true
  }

  /// The reader is looking at the page.
  public func look(at now: Date = .now) {
    guard isLoaded else { return }
    let next = visit.touched(at: now.milliseconds)
    if next.marker != visit.marker { visitBefore = visit }
    keep(next)
  }

  private func keep(_ visit: FeedsVisit) {
    guard visit != self.visit else { return }
    self.visit = visit
    try? store.keep(visit, as: "visit")
  }

  /// Sends what the reader did, and takes what's new.
  public func refresh() async {
    isFetchWanted = true
    await run()
  }

  /// Before the reader signs out.
  public func send() async { await run() }

  /// One at a time: asked for while one is running, it goes round again.
  private func run() async {
    guard isLoaded else { return }
    isSendWanted = true
    if let running { return await running.value }
    let task = Task {
      while isSendWanted || isFetchWanted {
        let isFetch = isFetchWanted
        (isSendWanted, isFetchWanted) = (false, false)
        do {
          do {
            try await sendWaiting()
          } catch let error as SkyreaderError where error != .signedOut {
            // It's tried again the next time, and mustn't keep what's new from the reader.
          }
          if isFetch { try await fetch() }
        } catch SkyreaderError.signedOut {
          library.onSignedOut?()
        } catch is URLError {
          problem = nil
        } catch {
          if isFetch { problem = "Couldn’t update your feeds." }
        }
      }
      running = nil
    }
    running = task
    await task.value
  }

  private func sendWaiting() async throws {
    var trouble: (any Error)?
    var hasSent = false
    while let change = queue.first {
      do {
        try await client.send(change)
        change.apply(to: &fetched)
      } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429
      {
        // It won't have it: a site followed no more, say. The next fetch shows how it is.
      } catch {
        trouble = error
      }
      if trouble != nil { break }
      queue.removeFirst()
      hasSent = true
    }
    if hasSent {
      // The sites first, or what was sent would be in neither for a moment.
      await keepSites()
      try? store.keep(queue, as: "feeds")
    }
    if let trouble { throw trouble }
  }

  private func keepSites() async {
    let (store, sites) = (store, fetched)
    await Task.detached { try? store.keep(sites, as: "sites") }.value
  }

  private func fetch() async throws {
    isFetching = true
    defer { isFetching = false }
    fetched = try await client.sites()
    hasSites = true
    problem = nil
    show()
    fetchedAt = .now
    await keepSites()
    // Another device may have been here since this one was.
    let server = try await client.feedsVisit()
    if let seen = server.lastSeen, seen > visitBefore.lastSeen ?? 0,
      server.marker != visit.marker || seen > visit.lastSeen ?? 0
    {
      visitBefore = server
      keep(server.touched(at: visit.lastSeen ?? seen))
    }
    if visit != server, visit.lastSeen != nil { try await client.send(visit) }
  }

  private func show() {
    var sites = fetched
    for change in queue { change.apply(to: &sites) }
    self.sites = sites
  }

  private func perform(_ what: FeedChange.What) {
    let change = FeedChange(what: what, time: Date().milliseconds)
    queue.append(change)
    try? store.keep(queue, as: "feeds")
    change.apply(to: &sites)
    Task { await run() }
  }

  // MARK: What the reader does

  public func isNew(_ post: SitePost) -> Bool {
    guard let marker = visit.marker else { return false }
    return !post.read && post.publishedAt > marker
  }

  public func open(_ post: SitePost, in site: Site) {
    if !post.read { perform(.open(post: post.id, site.kind)) }
  }

  public func hide(_ post: SitePost, _ isHidden: Bool = true, in site: Site) {
    perform(.hide(post: post.id, site.kind, isHidden))
  }

  public func give(_ site: Site, _ room: Room) { perform(.room(site: site.rkey, room)) }

  public func isInQueue(_ post: SitePost) -> Bool {
    library.save(of: post).map { !$0.isArchived } ?? library.postsBeingSaved.contains(post.id)
  }

  /// To the Queue. Answers with how to undo that, or nil if the phone couldn't keep it until
  /// there's a connection.
  public func save(_ post: SitePost, from site: Site) -> (@MainActor () -> Void)? {
    let library = library
    if let save = library.save(of: post) {
      guard save.isArchived else { return {} }
      library.perform(.archive(save: save.rkey, false))
      return { library.perform(.archive(save: save.rkey, true)) }
    }
    guard library.save(post, from: site) else { return nil }
    return { library.unsave(post) }
  }

  /// Out of the Queue, into the Archive. Answers with how to undo that.
  public func takeOut(_ post: SitePost, from site: Site) -> @MainActor () -> Void {
    let library = library
    guard let save = library.save(of: post) else {
      library.unsave(post)
      return { _ = library.save(post, from: site) }
    }
    library.perform(.archive(save: save.rkey, true))
    return { library.perform(.archive(save: save.rkey, false)) }
  }

  /// All there is to read of it. When the feed only has a summary, its page is asked too.
  public func text(of post: SitePost, in site: Site) async -> SaveText {
    if let html = texts[post.id] { return .html(html) }
    if let save = library.save(of: post), let html = await library.keptText(of: save.rkey) {
      return html
    }
    do {
      let (html, isWhole) = try await client.fullText(
        of: .init(site: site.rkey, id: post.id, kind: site.kind), at: post.webAddress,
        orSummary: true)
      guard !html.trimmed.isEmpty else { return .none }
      if isWhole { texts[post.id] = html }
      return .html(html)
    } catch SkyreaderError.signedOut {
      library.onSignedOut?()
      return .unreachable
    } catch SkyreaderError.http(status: 404, _) {
      return .none
    } catch {
      return .unreachable
    }
  }
}

extension LibraryModel {
  /// The save of a post.
  public func save(of post: SitePost) -> Save? { save(ofPost: post.id, at: post.webAddress ?? "") }

  /// By its id, or by its address if that was saved as a link. Never by its title, which every
  /// issue of a newsletter can share.
  func save(ofPost id: String, at url: String) -> Save? {
    let saved = savedPosts
    if let rkey = saved.ids[id] { return library.saves[rkey] }
    guard let save = pageKey(url).flatMap({ saved.pages[$0] }).flatMap({ library.saves[$0] })
    else { return nil }
    // Each entry of a changelog can be a place on one page.
    return url.contains("#") && save.url != url ? nil : save
  }

  /// Saves a post, now or when there's a connection.
  func save(_ post: SitePost, from site: Site) -> Bool {
    guard let shared else { return false }
    var page = SharedPage(post, from: site, did: shared.did)
    // Saved, undone and saved again, it's still the one.
    if let rkey = rkeysOfPosts[post.id], unwanted.contains(rkey) { page.rkey = rkey }
    do { try shared.outbox.add(page) } catch { return false }
    unwanted.remove(page.rkey)
    rkeysOfPosts[post.id] = page.rkey
    postsBeingSaved.insert(post.id)
    Task { await sync() }
    return true
  }

  /// As if it had never been saved. It may be on its way by now, and then goes when it's here.
  func unsave(_ post: SitePost) {
    postsBeingSaved.remove(post.id)
    var rkeys = Set([rkeysOfPosts[post.id]].compactMap { $0 })
    for page in sharedPages where page.post?.id == post.id {
      shared?.outbox.remove(page)
      rkeys.insert(page.rkey)
    }
    for rkey in rkeys {
      if library.saves[rkey] == nil { unwanted.insert(rkey) } else { discard(rkey) }
    }
  }

  /// A save made by mistake: deleted, unless something was done with it since.
  func discard(_ rkey: String) {
    guard let save = library.saves[rkey] else { return }
    let isUntouched =
      save.highlights.isEmpty && save.tags.isEmpty && save.collections.isEmpty && !save.shelved
      && save.progress == nil && save.pdfPlace == nil && save.readings.isEmpty
      && save.resurfaceAt == nil
    perform(isUntouched ? .delete(save: rkey) : .archive(save: rkey, true))
  }

  /// A site's own icon, or else as `icon(of:)`.
  public func icon(of site: Site) async -> Picture? {
    if let url = site.icon.flatMap(URL.init), let picture = await picture(at: url) {
      return picture
    }
    guard let host = site.siteUrl.flatMap(URL.init)?.host?.lowercased() else { return nil }
    return await icon(ofHost: host)
  }

  /// Made as wide as the screen. The phone doesn't keep it.
  public func picture(at url: URL) async -> Picture? {
    await art("picture:" + url.absoluteString) {
      let picture = try await self.fetchLive(url, isAhead: false)
      return await Task.detached { picture?.small(1200) }.value
    }
  }

  /// It can't be had, whatever the connection.
  public func isMissing(pictureAt url: URL) -> Bool {
    missingArt.contains("picture:" + url.absoluteString)
  }
}
