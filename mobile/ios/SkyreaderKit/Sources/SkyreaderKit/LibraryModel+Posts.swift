import Foundation

/// What the reader does with a post they haven't saved: that saves it, and is done to the save
/// once the library has it. Until then it's kept with the page that's to be saved
/// (`SharedPage.then`), so having no connection, or closing the app, loses nothing.
extension LibraryModel {
  /// The save of a post, or what it would be.
  public func asSave(_ post: SitePost, from site: Site) -> Save {
    draft(post, from: site, with: doneToPosts[post.id] ?? []).save
  }

  /// `change` is one to what `asSave` gave.
  public func perform(_ change: Change, to post: SitePost, from site: Site) {
    if let save = finishSaving(post) { return perform(change.moved(to: save.rkey)) }
    let done = (doneToPosts[post.id] ?? []) + [Action(change, at: Date().milliseconds)]
    // As with a save, nothing's done that the server would turn down.
    guard draft(post, from: site, with: done).isDone else { return }
    if !save(post, from: site, then: done) {
      refusal = "Your phone couldn’t store that. It may be out of space."
    }
  }

  /// And whether the last of those could be done. A collection may have gone since.
  private func draft(
    _ post: SitePost, from site: Site, with done: [Action]
  ) -> (save: Save, isDone: Bool) {
    let save =
      save(of: post)
      ?? Save(
        rkey: post.id, url: post.webAddress ?? "", title: post.title, author: post.author,
        description: post.excerpt.isEmpty ? nil : post.excerpt, contentType: "article",
        domain: post.webURL?.host() ?? site.title, image: post.image, wordCount: post.words,
        savedAt: "", itemGuid: post.id, shelved: false, tags: [], readings: [], highlights: [],
        collections: [])
    guard !done.isEmpty else { return (save, true) }
    var library = Library()
    library.collections = self.library.collections
    library.saves[save.rkey] = save
    var isDone = true
    for action in done {
      isDone = library.apply(Action(action.change.moved(to: save.rkey), at: action.at))
    }
    return (library.saves[save.rkey] ?? save, isDone)
  }

  /// The save of a post, if the library has it, with what was done to the post before that done
  /// to it. First, so that it doesn't undo what's done next.
  @discardableResult
  func finishSaving(_ post: SitePost) -> Save? {
    guard let save = save(of: post) else { return nil }
    for page in sharedPages where page.post?.id == post.id { finish(page, on: save) }
    if postsBeingSaved.contains(post.id) { notePostsComing() }
    return library.saves[save.rkey]
  }

  /// `save` is what became of the page.
  func finish(_ page: SharedPage, on save: Save) {
    shared?.outbox.remove(page)
    // From another device. If it's this page's own, it has been archived since.
    if save.isArchived, page.wasSent != true { perform(.archive(save: save.rkey, false)) }
    for action in page.then ?? [] { perform(action.change.moved(to: save.rkey)) }
  }

  /// Which posts are on their way to the library, and what's to be done to them there. And what
  /// else is.
  func notePostsComing() {
    let all = sharedPages
    let names = all.filter { $0.post == nil }.map(\.name)
    if coming != names { coming = names }
    let pages = all.filter { $0.post != nil }
    let coming = Set(pages.map { $0.post!.id })
    if postsBeingSaved != coming { postsBeingSaved = coming }
    let done = pages.reduce(into: [String: [Action]]()) { $0[$1.post!.id] = $1.then }
    if doneToPosts != done { doneToPosts = done }
  }
}

extension Change {
  /// The same to another save. Only what can be done to a post, or to several saves at once, is
  /// any different.
  func moved(to save: String) -> Change {
    switch self {
    case .archive(_, let archived): .archive(save: save, archived)
    case .delete: .delete(save: save)
    case .shelve(_, let shelved): .shelve(save: save, shelved)
    case .tag(_, let tag, let on): .tag(save: save, tag, on: on)
    case .desk(_, let place): .desk(save: save, place: place)
    case .resurface(_, let at): .resurface(save: save, at: at)
    case .collect(let collection, _, let on): .collect(collection: collection, save: save, on: on)
    default: self
    }
  }
}
