import SkyreaderKit
import SwiftUI

/// Home to pick up from, Feeds for what's new, the Queue to read next, and the Shelf for
/// everything saved and what was highlighted in it. Beside them is Search, with the ways to
/// whatever has no tab.
struct LibraryScreen: View {
  private enum Place: String {
    case home = "Home"
    case feeds = "Feeds"
    case queue = "Queue"
    case shelf = "Shelf"
    case search = "Search"
  }

  let reader: Reader
  @Environment(Session.self) private var session
  @SceneStorage("place") private var place = Place.home
  @State private var shelfSide = ShelfSide.collections
  @State private var feeds: FeedsModel
  @State private var home = HomeReading()
  @State private var prompts = LibraryPrompts()
  /// Here, so that a page that's closed meanwhile takes no bad news with it.
  @State private var acts: PublicActs
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @State private var isLosingChanges = false
  /// What was found in Add to Skyreader, to be opened once that has gone.
  @State private var readAdded: (() -> Void)?
  @Environment(\.scenePhase) private var scenePhase

  init(reader: Reader) {
    self.reader = reader
    _feeds = State(initialValue: FeedsModel(library: reader.library))
    _acts = State(initialValue: PublicActs(library: reader.library))
  }

  private var model: LibraryModel { reader.library }

  /// A slow simulator can take longer than a few seconds to get to a button.
  private var isDrivenByTests: Bool {
    #if DEBUG
      CommandLine.arguments.contains("--sample-library")
    #else
      false
    #endif
  }

  /// Above the tabs, for a few seconds.
  @ViewBuilder private var undo: some View {
    if let done = prompts.done {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 4) {
          Text(done.text).padding(.trailing, done.undo == nil ? 20 : 0).frame(minHeight: 48)
          if done.offersShelf {
            Button("Show") {
              prompts.done = nil
              prompts.showDone()
            }
            .fontWeight(.semibold).foregroundStyle(Color.accentColor)
            .padding(.leading, 14).frame(minHeight: 48).contentShape(.rect)
            .layoutPriority(1)
          }
          if let undo = done.undo {
            Button("Undo") {
              undo()
              prompts.done = nil
            }
            .fontWeight(.semibold).foregroundStyle(Color.accentColor)
            .padding(.horizontal, 14).frame(minHeight: 48).contentShape(.rect)
            .layoutPriority(1)
          }
        }
        if let more = done.more {
          Button(more.title) {
            prompts.done = nil
            more.act()
          }
          .fontWeight(.semibold).foregroundStyle(Color.accentColor)
          .padding(.trailing, 20).frame(minHeight: 44).contentShape(.rect)
        }
      }
      .font(.subheadline).lineLimit(1)
      .padding(.leading, 20)
      .buttonStyle(.plain)
      .floats(in: .rect(cornerRadius: 24))
      .padding(.horizontal, 16).padding(.bottom, 72)
      .transition(.opacity)
      .task(id: done.id) {
        AccessibilityNotification.Announcement(done.text).post()
        try? await Task.sleep(
          for: .seconds(isVoiceOverOn || isDrivenByTests ? 20 : done.more == nil ? 5 : 8))
        if !Task.isCancelled { prompts.done = nil }
      }
    }
  }

  var body: some View {
    screen
      .saysRefusals(of: model, isOn: prompts.adding == nil)
      .confirmationDialog(
        "Delete this?",
        isPresented: .init(
          get: { prompts.deleting != nil }, set: { _ in prompts.deleting = nil }),
        titleVisibility: .visible, presenting: prompts.deleting
      ) { save in
        Button("Delete", role: .destructive) {
          prompts.delete([save.rkey], in: model)
        }
      } message: { save in
        Text(
          model.isBacked == true
            ? "“\(save.displayTitle)” will be gone for good, from Semble or Margin too."
            : "“\(save.displayTitle)” will be gone from all your devices.")
      }
      .confirmationDialog(
        "Sign out?", isPresented: $prompts.isSigningOut, titleVisibility: .visible
      ) {
        Button("Sign out", role: .destructive) {
          // What could still be undone has to reach the server first.
          prompts.done = nil
          Task { isLosingChanges = await !session.signOut() }
        }
      } message: {
        Text("What you’ve saved will be removed from this phone. It stays in your account.")
      }
      .alert("Sign out and lose changes?", isPresented: $isLosingChanges) {
        Button("Sign out", role: .destructive) {
          Task { await session.signOut(losingChanges: true) }
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("Some of what you did on this phone hasn’t reached Skyreader yet.")
      }
      // If the session turned out to be over, this finds out, and shows the sign-in page.
      .sheet(isPresented: $prompts.isDeletingAccount) {
        Task {
          await session.settleDeletion()
          await model.sync()
        }
      } content: {
        DeleteAccount()
      }
  }

  /// Apart from what it asks, or it's too much for the compiler at once.
  private var screen: some View {
    tabs
      // What was opened from Home is over the tabs too, which wait as they were.
      .allowsHitTesting(home.piece == nil && !home.isPicking)
      .accessibilityHidden(home.piece != nil || home.isPicking)
      .background(Color(.ground).ignoresSafeArea())
      .background { PageStudio(home: home) }
      .overlay { HomePicker(home: home) }
      .overlay { OpenedPage(home: home) }
      .overlay(alignment: .bottom) { undo }
      .sheet(item: $prompts.filing) { FilingSheet(filing: $0) }
      .sheet(item: $prompts.adding) {
        readAdded?()
        readAdded = nil
      } content: { adding in
        AddSheet(adding) { save in
          let rkey = save.rkey
          // It has no place to grow out of.
          readAdded = { (adding.read ?? { home.open($0, at: .desk($0)) })(rkey) }
        }
      }
      .animation(.easeOut(duration: 0.25), value: prompts.done?.id)
      .environment(model)
      .environment(feeds)
      .environment(prompts)
      .environment(home)
      .environment(acts)
      .publicActs(acts)
      .onChange(of: prompts.timesDoneShown) {
        home.isPicking = false
        home.leave()
        shelfSide = .collections
        place = .shelf
      }
      .task {
        do {
          try await model.load()
          await model.sync()
          #if DEBUG
            if CommandLine.arguments.contains("--desk") {
              model.changeDesk {
                $0.put("3ksaveaaaaaaa")
                $0.put("3ksaveddddddd")
              }
            }
          #endif
          await model.fetchForOffline()
        } catch {
          prompts.loadFailed = true
        }
      }
      .task { await model.learnBacking() }
      .task {
        await feeds.load()
        await feeds.send()
      }
      .onChange(of: scenePhase) {
        guard scenePhase == .background else { return }
        // It may not be back for days, so what could still be undone is sent as well.
        prompts.done = nil
        let time = BackgroundTime()
        Task {
          await feeds.send()
          await model.sync()
          time.end()
        }
      }
  }

  /// What the reader taps. The Shelf's tab is the way to its collections, whatever was looked at
  /// there last.
  private var tapped: Binding<Place> {
    .init(
      get: { place },
      set: {
        if $0 == .shelf { shelfSide = .collections }
        place = $0
      })
  }

  /// From iOS 26 Search is a button of its own beside the others, and before that the last of them.
  @ViewBuilder private var tabs: some View {
    if #available(iOS 18.0, *) {
      TabView(selection: tapped) {
        Tab(Place.home.rawValue, systemImage: "house", value: Place.home) { homePage }
        Tab(Place.feeds.rawValue, systemImage: "newspaper", value: Place.feeds) { feedsPage }
        Tab(Place.queue.rawValue, systemImage: "tray", value: Place.queue) { queuePage }
        Tab(Place.shelf.rawValue, systemImage: "books.vertical", value: Place.shelf) { shelfPage }
        Tab(value: Place.search, role: .search) { searchPage }
      }
      .searchesAtOnce()
    } else {
      TabView(selection: tapped) {
        homePage.tabItem { Label("Home", systemImage: "house") }.tag(Place.home)
        feedsPage.tabItem { Label("Feeds", systemImage: "newspaper") }.tag(Place.feeds)
        queuePage.tabItem { Label("Queue", systemImage: "tray") }.tag(Place.queue)
        shelfPage.tabItem { Label("Shelf", systemImage: "books.vertical") }.tag(Place.shelf)
        searchPage.tabItem { Label("Search", systemImage: "magnifyingglass") }.tag(Place.search)
      }
    }
  }

  private var homePage: some View {
    HomePage(
      handle: reader.handle, home: home, showQueue: { place = .queue },
      showHighlights: { showHighlights() })
  }

  private var feedsPage: some View {
    FeedsPage(handle: reader.handle, home: home, isShown: place == .feeds)
  }

  private var queuePage: some View { QueuePage(handle: reader.handle) }
  private var shelfPage: some View { ShelfPage(handle: reader.handle, side: $shelfSide) }

  private var searchPage: some View {
    SearchPage(
      did: reader.did, home: home, showHighlights: { showHighlights() },
      lookBack: { showHighlights(lookingBack: true) })
  }

  private func showHighlights(lookingBack: Bool = false) {
    prompts.showHighlights(lookingBack: lookingBack)
    shelfSide = .highlights
    place = .shelf
  }
}

extension View {
  /// Going to Search is starting to type, and giving up goes back to the tab before.
  @ViewBuilder fileprivate func searchesAtOnce() -> some View {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        tabViewSearchActivation(.searchTabSelection)
      } else {
        self
      }
    #else
      self
    #endif
  }
}

/// What the tabs ask for, and the screen around them shows.
@MainActor @Observable
final class LibraryPrompts {
  var deleting: Save?
  /// The last one that was, for its text to close.
  var deleted: String?
  /// It was loose on the Desk.
  var wasDeletedLoose = false
  /// Just now, and what undoes it.
  var done: Done? {
    didSet { if let oldValue, oldValue.id != done?.id { oldValue.settle() } }
  }
  /// Goes up each time the reader asks to see what they're done with, on the Shelf.
  private(set) var timesDoneShown = 0
  /// And each time they ask for their highlights, which are on its other side.
  private(set) var timesHighlightsShown = 0
  /// The last time, it was to look back on a few.
  private(set) var isLookingBack = false
  /// Saves whose collections are being chosen from a list. Up here, as the list may give way to
  /// something else while they are.
  var filing: Filing?
  var adding: Adding?
  var isSigningOut = false
  var isDeletingAccount = false
  var loadFailed = false
}

struct Done: Identifiable {
  let id = UUID()
  let text: String
  /// Nil if it only says what happened.
  let undo: (() -> Void)?
  /// Something else it may have been about.
  var more: More?
  /// It's among what's done with, on the Shelf.
  var offersShelf = false
  /// Once it can't be undone any more. Also after it was.
  var settle: () -> Void = {}

  struct More {
    let title: String
    let act: () -> Void
  }

  init(_ text: String, undo: (() -> Void)? = nil) {
    self.text = text
    self.undo = undo
  }
}

extension Done {
  /// The one thing said wherever a save is finished.
  static func finished(
    _ count: Int = 1, offersShelf: Bool = true, undo: @escaping () -> Void
  ) -> Done {
    var done = Done(
      count == 1 ? "Done. It’s on your Shelf" : "Done. They’re on your Shelf", undo: undo)
    done.offersShelf = offersShelf
    return done
  }
}

extension LibraryPrompts {
  func showDone() { timesDoneShown += 1 }

  func showHighlights(lookingBack: Bool) {
    isLookingBack = lookingBack
    timesHighlightsShown += 1
  }

  /// Deletes it, after asking if there would be no way back.
  func askToDelete(_ save: Save, in model: LibraryModel) {
    if model.isBacked == false { delete([save.rkey], in: model) } else { deleting = save }
  }

  /// They go from the phone at once, and from the server when they can't be undone any more. What
  /// Semble or Margin backs has no way back.
  func delete(_ rkeys: [String], in model: LibraryModel) {
    wasDeletedLoose = model.desk.loose.map(rkeys.contains) ?? false
    if model.isBacked == true {
      model.perform(.delete(save: ""), toAll: rkeys)
    } else {
      guard let deletion = model.delete(rkeys) else { return }
      let text = rkeys.count == 1 ? "Deleted" : "Deleted \(rkeys.count.formatted()) saves"
      var done = Done(text) { [weak self] in
        self?.deleted = nil
        model.undo(deletion)
      }
      done.settle = { model.finish(deletion) }
      self.done = done
    }
    deleted = rkeys.count == 1 ? rkeys[0] : nil
  }

  /// Done with it, or back in the Queue, and what undoes that: also where it lay on the Desk, and
  /// when it was due back.
  func setDone(
    _ save: Save, _ isDone: Bool, in model: LibraryModel, offersShelf: Bool = true,
    hasComeBack: Bool = false
  ) {
    let rkey = save.rkey
    let place = model.desk.pieces.firstIndex(of: rkey)
    let isLoose = model.desk.loose == rkey
    guard isDone else {
      model.perform(.archive(save: rkey, false))
      done = Done("Back in your Queue") {
        guard model.library.saves[rkey] != nil else { return }
        model.perform(.archive(save: rkey, true))
        if let place { model.changeDesk { $0.putBack(rkey, at: place, loose: isLoose) } }
      }
      return
    }
    let time = save.resurfaceAt
    model.perform(.archive(save: rkey, true))
    if hasComeBack { model.cameBack(rkey) }
    done = .finished(offersShelf: offersShelf) {
      // Deleted since: there's nothing to put back.
      guard let now = model.library.saves[rkey] else { return }
      model.perform(.archive(save: rkey, false))
      if hasComeBack, now.resurfaceAt != time { model.perform(.resurface(save: rkey, at: time)) }
      if let place { model.changeDesk { $0.putBack(rkey, at: place, loose: isLoose) } }
    }
  }
}

/// What a tab has gone on to from its first screen.
enum Opened: Hashable {
  case save(String)
  /// One of the Shelf's, or all that's on it.
  case collection(String?)
  /// Of all that's on it, what the reader is done with, and what they once put there by hand.
  case done, kept
  /// A few highlights to see again.
  case lookBack
  /// One the reader follows, in Feeds.
  case site(Site)
}

private struct QueuePage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  @State private var opened: [Opened] = []
  @State private var picking = Picking()
  @AppStorage("queue.oldestFirst") private var isOldestFirst = false

  var body: some View {
    let all = model.library.inbox
    let saves = all.tagged(picking.tags)
    NavigationStack(path: $opened) {
      SaveList(
        saves: saves, showsAges: true, isOldestFirst: isOldestFirst, picking: $picking,
        note: coming, showDone: prompts.showDone,
        open: { opened = [.save($0.rkey)] }
      ) {
        SaveCard(save: $0)
      } nothing: {
        ContentUnavailableView {
          Label("Nothing left to read", systemImage: "tray")
        } description: {
          Text("What you save in Skyreader lands here.")
        } actions: {
          if model.library.saves.values.contains(where: \.isArchived) {
            Button("See what you’re done with", action: prompts.showDone)
          }
        }
      }
      .leadingTitle(picking.title(among: saves) ?? "Queue") { title in
        if picking.isOn {
          title
        } else {
          TitleMenu(title: title) {
            Picker("Sort", selection: $isOldestFirst) {
              Text("Newest first").tag(false)
              Text("Oldest first").tag(true)
            }
            ListChoices(saves: all, picking: $picking)
          }
          .accessibilityValue(picking.filterValue)
        }
      }
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          if picking.isOn {
            PickingTools(saves: all, picking: $picking)
          } else {
            AddButton()
            AccountMenu(handle: handle)
          }
        }
      }
      .picks($picking, from: saves, offersShelf: true)
      .opensSaves(of: model, $opened)
    }
  }

  /// Links and files that aren't here yet.
  private var coming: String? {
    guard let first = model.coming.first else { return nil }
    let what = model.coming.count == 1 ? "“\(first)”" : "\(model.coming.count) things"
    return model.isSyncing || model.isSendingFiles ? "Adding \(what)…" : "Waiting to add \(what)."
  }
}

struct AccountMenu: View {
  let handle: String
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    Menu {
      Section(handle) {
        Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right") {
          prompts.isSigningOut = true
        }
        Button("Delete account", systemImage: "trash", role: .destructive) {
          prompts.isDeletingAccount = true
        }
      }
    } label: {
      Label("Account", systemImage: "person.crop.circle")
    }
  }
}

/// A title that's also a menu of what the list can show.
struct TitleMenu<Choices: View>: View {
  let title: LargeTitle
  @ViewBuilder let choices: Choices

  var body: some View {
    Menu {
      choices
    } label: {
      HStack(spacing: 6) {
        title
        Image(systemName: "chevron.down").font(.system(size: 17, weight: .semibold))
          .foregroundStyle(.secondary)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .offset(x: menuInset)
    .accessibilityIdentifier("show")
  }
}

/// iOS 26 sets a menu in the bar this far in, so the title wouldn't line up with the rows.
private var menuInset: CGFloat {
  if #available(iOS 26.0, *) { -10 } else { 0 }
}

extension View {
  func opensSaves(of model: LibraryModel, _ opened: Binding<[Opened]>) -> some View {
    navigationDestination(for: Opened.self) {
      switch $0 {
      case .save(let rkey):
        ReaderScreen(rkey: rkey, library: model)
      case .collection(let id):
        CollectionScreen(list: id.map { .collection($0) } ?? .everything, opened: opened)
      case .done: CollectionScreen(list: .everything, part: .done, opened: opened)
      case .kept: CollectionScreen(list: .kept, opened: opened)
      case .lookBack: LookBack()
      case .site(let site): SitePage(opened: site)
      }
    }
  }

  /// A large title in the bar itself, beside the account, where it can be a menu.
  func leadingTitle(
    _ title: String, @ViewBuilder _ shown: @escaping (LargeTitle) -> some View
  ) -> some View {
    navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .withoutPlainTitle()
      .leadingItem { shown(LargeTitle(text: title)) }
  }

  @ViewBuilder private func withoutPlainTitle() -> some View {
    if #available(iOS 18.0, *) {
      toolbar(removing: .title)
    } else {
      toolbar {
        ToolbarItem(placement: .principal) { Text(verbatim: "").accessibilityHidden(true) }
      }
    }
  }

  @ViewBuilder
  private func leadingItem(@ViewBuilder _ item: @escaping () -> some View) -> some View {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        toolbar {
          // It's a title, so no glass under it.
          ToolbarItem(placement: .topBarLeading) { item() }.sharedBackgroundVisibility(.hidden)
        }
      } else {
        toolbar { ToolbarItem(placement: .topBarLeading) { item() } }
      }
    #else
      toolbar { ToolbarItem(placement: .topBarLeading) { item() } }
    #endif
  }
}

struct LargeTitle: View {
  let text: String

  var body: some View {
    // One size: the bar has one height.
    Text(text).font(.system(size: 32, weight: .bold)).lineLimit(1).fixedSize()
      .accessibilityAddTraits(.isHeader)
  }
}
