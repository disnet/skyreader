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
  /// Posts on their way to the Queue.
  private var saving: Set<String> = []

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
    saving = library.postsBeingSaved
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
          try await sendWaiting()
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
    while let change = queue.first {
      do {
        try await client.send(change)
      } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429
      {
        // It won't have it: a site followed no more, say. The next fetch shows how it is.
        queue.removeFirst()
        try? store.keep(queue, as: "feeds")
        continue
      }
      change.apply(to: &fetched)
      queue.removeFirst()
      try? store.keep(queue, as: "feeds")
    }
  }

  private func fetch() async throws {
    isFetching = true
    defer { isFetching = false }
    fetched = try await client.sites()
    hasSites = true
    problem = nil
    show()
    let (store, sites) = (store, fetched)
    await Task.detached { try? store.keep(sites, as: "sites") }.value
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
    library.save(of: post).map { !$0.isArchived } ?? saving.contains(post.id)
  }

  /// To the Queue. False if the phone couldn't keep it until there's a connection.
  @discardableResult
  public func save(_ post: SitePost, from site: Site) -> Bool {
    if let save = library.save(of: post) {
      if save.isArchived { library.perform(.archive(save: save.rkey, false)) }
      return true
    }
    guard library.save(post, from: site) else { return false }
    saving.insert(post.id)
    return true
  }

  /// Out of the Queue: into the Archive if the reader did anything with it, and otherwise as if
  /// it had never been saved.
  public func takeOut(_ post: SitePost) {
    saving.remove(post.id)
    guard let save = library.save(of: post) else { return library.forget(post) }
    let isUntouched =
      save.highlights.isEmpty && save.tags.isEmpty && save.collections.isEmpty && !save.shelved
    library.perform(isUntouched ? .delete(save: save.rkey) : .archive(save: save.rkey, true))
  }

  /// All there is to read of it. When the feed only has a summary, its page is asked too.
  public func text(of post: SitePost, in site: Site) async -> SaveText {
    if let html = texts[post.id] { return .html(html) }
    if let save = library.save(of: post), let html = await library.keptText(of: save.rkey) {
      return html
    }
    do {
      let (html, isWhole) = try await client.fullText(
        of: .init(site: site.rkey, id: post.id, kind: site.kind), at: post.url)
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
  /// The save of a post. One with no address, as a newsletter is, goes by its title.
  public func save(of post: SitePost) -> Save? {
    let key = post.url.flatMap(pageKey) ?? "\n" + post.title
    return pages[key].flatMap { library.saves[$0] }
  }

  /// Those of posts that haven't been sent yet.
  var postsBeingSaved: Set<String> {
    guard let shared else { return [] }
    return Set(shared.outbox.pages(for: shared.did).compactMap { $0.post?.id })
  }

  /// Saves a post, now or when there's a connection.
  func save(_ post: SitePost, from site: Site) -> Bool {
    guard let shared else { return false }
    let page = SharedPage(post, from: site, did: shared.did)
    do { try shared.outbox.add(page) } catch { return false }
    Task { await sync() }
    return true
  }

  /// One that was to be saved.
  func forget(_ post: SitePost) {
    guard let shared else { return }
    for page in shared.outbox.pages(for: shared.did) where page.post?.id == post.id {
      shared.outbox.remove(page)
    }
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
}
