import Foundation

/// What the reader does with a post they haven't saved: that saves it, and is done to the save
/// once the library has it. Until then it's kept with the page that's to be saved
/// (`SharedPage.then`), so having no connection, or closing the app, loses nothing.
extension LibraryModel {
  /// The save of a post, or what it would be.
  public func asSave(_ post: SitePost, from site: Site) -> Save {
    save(of: post) ?? draft(post, from: site, with: doneToPosts[post.id] ?? [])!
  }

  /// `change` is one to what `asSave` gave.
  public func perform(_ change: Change, to post: SitePost, from site: Site) {
    if let save = save(of: post) { return perform(change.moved(to: save.rkey)) }
    let done =
      (doneToPosts[post.id] ?? []) + [Action(change.moved(to: post.id), at: Date().milliseconds)]
    // As with a save, nothing's done that the server would turn down.
    guard draft(post, from: site, with: done) != nil else { return }
    if !save(post, from: site, then: done) {
      refusal = "Your phone couldn’t store that. It may be out of space."
    }
  }

  /// Nil if the last of those couldn't be done.
  private func draft(_ post: SitePost, from site: Site, with done: [Action]) -> Save? {
    var library = Library()
    library.collections = self.library.collections
    library.saves[post.id] = Save(
      rkey: post.id, url: post.webAddress ?? "", title: post.title, author: post.author,
      description: post.excerpt.isEmpty ? nil : post.excerpt, contentType: "article",
      domain: post.webURL?.host() ?? site.title, image: post.image, wordCount: post.words,
      savedAt: "", itemGuid: post.id, shelved: false, tags: [], readings: [], highlights: [],
      collections: [])
    var isDone = true
    for action in done { isDone = library.apply(action) }
    return isDone ? library.saves[post.id] : nil
  }

  /// What was done to a post before it was saved, now that it is.
  func finish(_ page: SharedPage, on rkey: String) {
    for action in page.then ?? [] { perform(action.change.moved(to: rkey)) }
  }

  /// Which posts are on their way to the library, and what's to be done to them there.
  func notePostsComing() {
    let pages = sharedPages.filter { $0.post != nil }
    let coming = Set(pages.map { $0.post!.id })
    if postsBeingSaved != coming { postsBeingSaved = coming }
    let done = pages.reduce(into: [String: [Action]]()) { $0[$1.post!.id] = $1.then }
    if doneToPosts != done { doneToPosts = done }
  }
}

extension Change {
  /// The same to another save. Only what can be done to a post is any different.
  fileprivate func moved(to save: String) -> Change {
    switch self {
    case .shelve(_, let shelved): .shelve(save: save, shelved)
    case .tag(_, let tag, let on): .tag(save: save, tag, on: on)
    case .resurface(_, let at): .resurface(save: save, at: at)
    case .collect(let collection, _, let on): .collect(collection: collection, save: save, on: on)
    default: self
    }
  }
}
