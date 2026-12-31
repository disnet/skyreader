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
  /// The one long list, once it was asked for.
  public private(set) var longList: LongList?
  /// All the posts of the sites whose own page was opened, as far as they have come.
  private var archives: [String: Archive] = [:]

  public struct LongList {
    public let folder: String?
    /// The sites that had room when it was asked for.
    fileprivate let sites: Set<String>
    fileprivate(set) var posts: [SitePost]
    /// Where what comes after it begins, if there is any.
    public fileprivate(set) var next: String?
    /// Only what the phone has.
    public fileprivate(set) var isPartial = false
  }

  private struct Archive {
    var posts: [SitePost]
    var next: Int?
  }

  @ObservationIgnored public let library: LibraryModel
  @ObservationIgnored private var fetched: [Site] = []
  /// Oldest first.
  @ObservationIgnored private var queue: [FeedChange] = []
  /// The one on its way.
  @ObservationIgnored private var sending: FeedChange?
  /// Since the app started, oldest first.
  @ObservationIgnored private var sent: [FeedChange] = []
  /// Before the reader looked just now.
  @ObservationIgnored private var visitBefore = FeedsVisit()
  @ObservationIgnored private var running: Task<Void, Never>?
  @ObservationIgnored private var isSendWanted = false
  @ObservationIgnored private var isFetchWanted = false
  @ObservationIgnored private var isUndoOver = false
  @ObservationIgnored private var texts: [String: String] = [:]
  /// The rkeys of what was followed since it was found, by its source.
  private var follows: [String: String] = [:]
  /// When the sites last came.
  public private(set) var fetchedAt: Date?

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

  /// Unless they came a moment ago.
  public func refreshIfOld() async {
    if fetchedAt.map({ -$0.timeIntervalSinceNow > 120 }) ?? true { await refresh() }
  }

  /// All of it, also what could still be undone: before the reader signs out, say.
  public func send() async {
    isUndoOver = true
    await run()
    isUndoOver = false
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
    var stuck: [FeedChange] = []
    defer { sending = nil }
    while let change = queue.first(where: {
      !stuck.contains($0) && (isUndoOver || !$0.isHeld(at: .now))
    }) {
      sending = change
      do {
        try await client.send(change)
        change.apply(to: &fetched)
        sent.append(change)
      } catch SkyreaderError.http(let status, _) where (400..<500).contains(status) && status != 429
      {
        // It won't have it: a site followed no more, say. The next fetch shows how it is.
      } catch let error as SkyreaderError where error != .signedOut && change.isUnfollow {
        // It takes the reader's own server too, and what comes after doesn't depend on it.
        stuck.append(change)
        continue
      } catch {
        trouble = error
        break
      }
      queue.removeAll { $0 == change }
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
    // More came in between than were sent, so they don't join up any more.
    archives = archives.filter { rkey, archive in
      let known = Set(archive.posts.map(\.id))
      return sites.first { $0.rkey == rkey }?.posts.contains { known.contains($0.id) } ?? false
    }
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

  /// As they came, with what the reader did since they were asked for: when that many changes
  /// had been sent.
  private func changed(_ posts: [SitePost], since count: Int) -> [SitePost] {
    var posts = posts
    for change in sent[count...] + queue { change.apply(to: &posts) }
    return posts
  }

  private func perform(_ what: FeedChange.What) {
    let change = FeedChange(what: what, time: Date().milliseconds)
    queue.append(change)
    try? store.keep(queue, as: "feeds")
    change.apply(to: &sites)
    if longList != nil { change.apply(to: &longList!.posts) }
    for site in archives.keys { change.apply(to: &archives[site]!.posts) }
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

  /// Answers with how to undo that.
  public func add(_ rules: [SiteRule], to site: Site) -> @MainActor () -> Void {
    let before = self.rules(of: site)
    var all = before
    for rule in rules where !all.contains(rule) && all.count < SiteRule.most { all.append(rule) }
    let new = all.dropFirst(before.count)
    guard !new.isEmpty else { return {} }
    set(all, for: site)
    return { [self] in set(self.rules(of: site).filter { !new.contains($0) }, for: site) }
  }

  /// Answers with how to undo that.
  public func remove(_ rule: SiteRule, from site: Site) -> @MainActor () -> Void {
    set(rules(of: site).filter { $0 != rule }, for: site)
    return { [self] in _ = add([rule], to: site) }
  }

  /// Hides every post that starts like this one, which then isn't hidden by hand any more.
  /// Answers with how to undo that.
  public func hideAll(like post: SitePost, _ opening: String, in site: Site)
    -> @MainActor () -> Void
  {
    hide(post, false, in: site)
    return add([.title(opening)], to: site)
  }

  private func rules(of site: Site) -> [SiteRule] {
    (sites.first { $0.rkey == site.rkey } ?? site).rules
  }

  private func set(_ rules: [SiteRule], for site: Site) {
    perform(.rules(site: site.rkey, rules))
    // The server says how long each post is once there's a rule for it, and sends more of them.
    Task { await refresh() }
  }

  /// It's gone from the page at once. Answers with how to undo that, for as long as
  /// `FeedChange.undoable`.
  public func unfollow(_ site: Site) -> @MainActor () -> Void {
    perform(.unfollow(site: site.rkey))
    Task {
      try? await Task.sleep(for: .milliseconds(FeedChange.undoable + 100))
      await run()
    }
    return { [self] in _ = keepFollowing(site.rkey) }
  }

  /// Takes back an unfollow that wasn't sent yet.
  private func keepFollowing(_ rkey: String) -> Bool {
    let unfollow = FeedChange.What.unfollow(site: rkey)
    guard sending?.what != unfollow, queue.contains(where: { $0.what == unfollow }) else {
      return false
    }
    queue.removeAll { $0.what == unfollow }
    try? store.keep(queue, as: "feeds")
    show()
    return true
  }

  // MARK: Finding a site

  /// Throws what there is to say to the reader.
  public func find(_ query: String) async throws -> FoundSites {
    try await asking { try await client.find(query) }
  }

  /// What can be followed at any of these, those of the first before the next's. Throws if none of
  /// them could be read.
  public func find(atAnyOf places: [String]) async throws -> [FoundSite] {
    let looks = places.map { place in Task { try await find(place).found } }
    return try await withTaskCancellationHandler {
      var found: [FoundSite] = []
      var trouble: (any Error)?
      for look in looks {
        do {
          for site in try await look.value where !found.contains(where: { $0.id == site.id }) {
            found.append(site)
          }
        } catch { trouble = trouble ?? error }
      }
      if found.isEmpty, let trouble { throw trouble }
      return found
    } onCancel: {
      looks.forEach { $0.cancel() }
    }
  }

  /// The one the reader follows, if they do.
  public func followed(_ found: FoundSite) -> Site? {
    let rkey = follows[found.source] ?? found.rkey
    return rkey.flatMap { rkey in sites.first { $0.rkey == rkey } }
  }

  /// Throws what there is to say to the reader.
  public func follow(_ found: FoundSite) async throws {
    if let rkey = follows[found.source] ?? found.rkey {
      if keepFollowing(rkey) { return }
      // The unfollow may be on its way. Then it's followed anew after that, unless it failed.
      if sending?.what == .unfollow(site: rkey) {
        await run()
        if keepFollowing(rkey) { return }
      }
    }
    let rkey = try await asking { try await client.follow(found) }
    follows[found.source] = rkey
    await refresh()
    // The server is reading its feed now.
    Task {
      for wait in [4, 12] {
        guard sites.first(where: { $0.rkey == rkey })?.posts.isEmpty == true else { return }
        try? await Task.sleep(for: .seconds(wait))
        await refresh()
      }
    }
  }

  private func asking<T: Sendable>(_ ask: () async throws -> T) async throws -> T {
    do {
      return try await ask()
    } catch SkyreaderError.signedOut {
      library.onSignedOut?()
      throw FeedsTrouble(message: "You’re signed out.")
    } catch SkyreaderError.http(_, message: "subscription_limit_reached") {
      throw FeedsTrouble(message: "You follow as many sites as your plan has room for.")
    } catch SkyreaderError.http(status: 502, let message?) {
      throw FeedsTrouble(message: message)
    } catch let error as URLError where error.code != .cancelled {
      throw FeedsTrouble(message: "This needs a connection.")
    } catch is SkyreaderError {
      throw FeedsTrouble(message: "That didn’t work. Try again in a moment.")
    }
  }

  // MARK: Longer lists

  /// All of a site's posts that have come so far.
  public func posts(of site: Site) -> [SitePost] {
    let latest = (sites.first { $0.rkey == site.rkey } ?? site).posts
    guard let archive = archives[site.rkey] else { return latest }
    // One may have come since.
    let known = Set(archive.posts.map(\.id))
    let newest = archive.posts.first?.publishedAt ?? 0
    return latest.filter { !known.contains($0.id) && $0.publishedAt >= newest } + archive.posts
  }

  public func hasMorePosts(of site: Site) -> Bool {
    archives[site.rkey].map { $0.next != nil } ?? true
  }

  /// The site's posts from the newest, or those after what has come. False if they couldn't be had.
  public func loadPosts(of site: Site, more: Bool = false) async -> Bool {
    let before = more ? archives[site.rkey] : nil
    // Without its own list there's nothing to go on from.
    let more = before != nil
    if more, before?.next == nil { return true }
    let count = sent.count
    guard let page = try? await client.posts(of: site.rkey, after: before?.next ?? 0) else {
      return false
    }
    if more {
      // Unless it was asked for again meanwhile.
      guard let list = archives[site.rkey], list.next == before?.next else { return true }
      archives[site.rkey] = Archive(
        posts: joined(list.posts, changed(page.posts, since: count)), next: page.next)
    } else {
      let (posts, isJoined) = renewed(
        archives[site.rkey]?.posts ?? [], by: changed(page.posts, since: count))
      // New ones have moved the rest along. Too few of those only bring back some it has.
      let next = isJoined ? archives[site.rkey]?.next : page.next
      archives[site.rkey] = Archive(posts: posts, next: next)
    }
    return true
  }

  /// The one long list from the newest, or what comes after what has come. False if it couldn't
  /// be had.
  public func loadLongList(in folder: String?, more: Bool = false) async -> Bool {
    let before = more && longList?.folder == folder ? longList : nil
    if more, before?.next == nil { return true }
    let shown = sites.filter { $0.room != .none && (folder == nil || $0.folder == folder) }
    let rkeys = Set(shown.map(\.rkey))
    if longList?.folder != folder || longList?.isPartial != false {
      longList = LongList(
        folder: folder, sites: rkeys, posts: shown.longList(now: .now), isPartial: true)
    }
    // The server goes by the room it knows of.
    await run()
    let count = sent.count
    guard let page = try? await client.longList(in: folder, after: before?.next) else {
      return false
    }
    guard let list = longList, list.folder == folder else { return true }
    if more {
      guard list.next == before?.next else { return true }
      longList = LongList(
        folder: folder, sites: list.sites,
        posts: joined(list.posts, changed(page.posts, since: count)), next: page.next)
    } else {
      // What came before has nothing of a site that has come onto the page since.
      let isWhole = !list.isPartial && rkeys.isSubset(of: list.sites)
      let (posts, isJoined) = renewed(
        isWhole ? list.posts : [], by: changed(page.posts, since: count))
      longList = LongList(
        folder: folder, sites: rkeys, posts: posts, next: isJoined ? list.next : page.next)
    }
    return true
  }

  private func joined(_ posts: [SitePost], _ older: [SitePost]) -> [SitePost] {
    // Only its own feed says that no two posts have one id.
    var known: Set<[String?]> = []
    return (posts + older).filter { known.insert([$0.site, $0.id]).inserted }
      .sorted { $0.publishedAt > $1.publishedAt }
  }

  /// The newest again, with what had come after them, so a list scrolled far down stays as long.
  /// Not when there may be others in between.
  private func renewed(
    _ posts: [SitePost], by newest: [SitePost]
  ) -> (posts: [SitePost], isJoined: Bool) {
    guard let last = newest.last,
      let place = posts.lastIndex(where: { $0.id == last.id && $0.site == last.site })
    else { return (joined(newest, []), false) }
    return (joined(newest, Array(posts[(place + 1)...])), true)
  }

  /// Those of the long list that aren't hidden, each with its site.
  public var longListPosts: [ListedPost] {
    let sites = Dictionary(uniqueKeysWithValues: sites.map { ($0.rkey, $0) })
    return (longList?.posts ?? []).compactMap { post in
      guard let site = post.site.flatMap({ sites[$0] }), site.room != .none, !site.hides(post)
      else { return nil }
      return ListedPost(post: post, site: site)
    }
  }

  public struct ListedPost: Identifiable {
    public let post: SitePost
    public let site: Site
    public var id: [String] { [site.rkey, post.id] }
  }

  public func isInQueue(_ post: SitePost) -> Bool {
    library.save(of: post).map { !$0.isArchived } ?? library.postsBeingSaved.contains(post.id)
  }

  public func isArchived(_ post: SitePost) -> Bool {
    library.save(of: post)?.isArchived == true
  }

  /// To the Queue. Answers with how to undo that, or nil if the phone couldn't keep it until
  /// there's a connection.
  public func save(_ post: SitePost, from site: Site) -> (@MainActor () -> Void)? {
    let library = library
    if let save = library.finishSaving(post) {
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
    guard let save = library.finishSaving(post) else {
      let done = library.doneToPosts[post.id]
      library.unsave(post)
      return { _ = library.save(post, from: site, then: done) }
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

  /// Saves a post, now or when there's a connection, and then does what the reader did to it.
  func save(_ post: SitePost, from site: Site, then done: [Action]? = nil) -> Bool {
    guard let shared else { return false }
    var page =
      sharedPages.first { $0.post?.id == post.id } ?? SharedPage(post, from: site, did: shared.did)
    // Saved, undone and saved again, it's still the one. Or it was sent, and isn't back yet.
    if let rkey = rkeysOfPosts[post.id],
      unwanted.contains(rkey) || postsBeingSaved.contains(post.id)
    {
      page.rkey = rkey
    }
    page.then = done ?? page.then
    do { try shared.outbox.add(page) } catch { return false }
    unwanted.remove(page.rkey)
    rkeysOfPosts[post.id] = page.rkey
    postsBeingSaved.insert(post.id)
    doneToPosts[post.id] = page.then
    Task { await sync() }
    return true
  }

  /// As if it had never been saved. It may be on its way by now, and then goes when it's here.
  func unsave(_ post: SitePost) {
    postsBeingSaved.remove(post.id)
    doneToPosts[post.id] = nil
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
