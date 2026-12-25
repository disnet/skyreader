import SkyreaderKit
import SwiftUI

/// Everything saved: the Queue to read next, the Shelf to keep, and a search through both.
struct LibraryScreen: View {
  private enum Place: String {
    case queue = "Queue"
    case shelf = "Shelf"
    case search = "Search"
  }

  let reader: Reader
  @Environment(Session.self) private var session
  @SceneStorage("place") private var place = Place.queue
  @State private var prompts = LibraryPrompts()
  @State private var isLosingChanges = false

  private var model: LibraryModel { reader.library }

  var body: some View {
    TabView(selection: $place) {
      QueuePage(handle: reader.handle)
        .tabItem { Label("Queue", systemImage: "tray") }.tag(Place.queue)
      ShelfPage(handle: reader.handle)
        .tabItem { Label("Shelf", systemImage: "books.vertical") }.tag(Place.shelf)
      SearchPage()
        .tabItem { Label("Search", systemImage: "magnifyingglass") }.tag(Place.search)
    }
    .environment(model)
    .environment(prompts)
    .task {
      do {
        try await model.load()
        await model.sync()
        await model.fetchForOffline()
      } catch {
        prompts.loadFailed = true
      }
    }
    .alert(
      "That didn’t work",
      isPresented: .init(get: { model.refusal != nil }, set: { _ in model.refusal = nil })
    ) {
    } message: {
      Text(model.refusal ?? "")
    }
    .confirmationDialog(
      "Delete from your Library?",
      isPresented: .init(
        get: { prompts.deleting != nil }, set: { _ in prompts.deleting = nil }),
      titleVisibility: .visible, presenting: prompts.deleting
    ) { save in
      Button("Delete", role: .destructive) { model.perform(.delete(save: save.rkey)) }
    } message: { save in
      Text("“\(save.displayTitle)” will be gone from all your devices.")
    }
    .confirmationDialog(
      "Sign out?", isPresented: $prompts.isSigningOut, titleVisibility: .visible
    ) {
      Button("Sign out", role: .destructive) {
        Task { isLosingChanges = await !session.signOut() }
      }
    } message: {
      Text("Your Library will be removed from this phone. It stays in your account.")
    }
    .alert("Sign out and lose changes?", isPresented: $isLosingChanges) {
      Button("Sign out", role: .destructive) {
        Task { await session.signOut(losingChanges: true) }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Some of what you did on this phone hasn’t reached Skyreader yet.")
    }
  }
}

/// What the tabs ask for, and the screen around them shows.
@MainActor @Observable
final class LibraryPrompts {
  var deleting: Save?
  var isSigningOut = false
  var loadFailed = false
}

private struct QueuePage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [String] = []
  @State private var showsArchive = false

  var body: some View {
    NavigationStack(path: $opened) {
      SaveList(
        saves: showsArchive ? model.library.archive : model.library.inbox, opened: $opened
      ) {
        SaveRow(save: $0)
      } header: {
      } nothing: {
        if showsArchive {
          ContentUnavailableView(
            "Nothing archived", systemImage: "archivebox",
            description: Text("What you’ve finished with goes here."))
        } else {
          ContentUnavailableView(
            "Nothing to read", systemImage: "tray",
            description: Text("What you save in Skyreader lands here."))
        }
      }
      .titleMenu(showsArchive ? "Archive" : "Queue") {
        Picker("Show", selection: $showsArchive) {
          Label("Inbox", systemImage: "tray").tag(false)
          Label("Archive", systemImage: "archivebox").tag(true)
        }
      }
      .toolbar { ToolbarItem(placement: .topBarTrailing) { AccountMenu(handle: handle) } }
      .opensSaves(of: model)
    }
  }
}

private struct ShelfPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [String] = []
  /// One of the Shelf's collections, or all of it.
  @State private var collectionID: String?

  private var collection: ShelfCollection? {
    collectionID.flatMap { model.library.collections[$0] }
  }

  var body: some View {
    NavigationStack(path: $opened) {
      SaveList(
        saves: collection.map(model.library.saves(in:)) ?? model.library.shelf, opened: $opened
      ) {
        ShelfRow(save: $0)
      } header: {
        if !model.library.collections.isEmpty { collections }
      } nothing: {
        ContentUnavailableView(
          "Nothing here yet", systemImage: "books.vertical",
          description: Text("Swipe right on something to keep it on your Shelf."))
      }
      .navigationTitle("Shelf")
      .toolbar { ToolbarItem(placement: .topBarTrailing) { AccountMenu(handle: handle) } }
      .opensSaves(of: model)
    }
  }

  private var collections: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        chip("Everything", nil)
        ForEach(model.library.orderedCollections) { chip($0.name, $0.id) }
      }
      .padding(.horizontal, 20)
    }
    .scrollIndicators(.hidden)
    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))
    .listRowSeparator(.hidden)
  }

  private func chip(_ name: String, _ id: String?) -> some View {
    let isChosen = collection?.id == id
    return Button {
      collectionID = id
    } label: {
      Text(name).font(.subheadline.weight(.medium)).lineLimit(1)
        .foregroundStyle(isChosen ? Color.accentColor : .primary)
        .padding(.horizontal, 15).frame(minHeight: 36)
        .background(
          isChosen ? Color.accentColor.opacity(0.12) : Color(.tertiarySystemFill), in: .capsule
        )
        // As tall as a finger needs.
        .padding(.vertical, 4).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isChosen ? .isSelected : [])
  }
}

private struct SearchPage: View {
  @Environment(LibraryModel.self) private var model
  @State private var opened: [String] = []
  @State private var text = ""

  var body: some View {
    NavigationStack(path: $opened) {
      SaveList(saves: model.library.search(text), opened: $opened) {
        SaveRow(save: $0, showsWhere: true)
      } header: {
      } nothing: {
        if text.allSatisfy(\.isWhitespace) {
          ContentUnavailableView(
            "Search your Library", systemImage: "magnifyingglass",
            description: Text("By title, author, site or description."))
        } else {
          ContentUnavailableView.search(text: text)
        }
      }
      .navigationTitle("Search")
      .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always))
      .opensSaves(of: model)
    }
  }
}

private struct AccountMenu: View {
  let handle: String
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    Menu {
      Section(handle) {
        Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right") {
          prompts.isSigningOut = true
        }
      }
    } label: {
      Label("Account", systemImage: "person.crop.circle")
    }
  }
}

extension View {
  fileprivate func opensSaves(of model: LibraryModel) -> some View {
    navigationDestination(for: String.self) { ReaderScreen(rkey: $0, library: model) }
  }

  /// A large title that's a menu, from iOS 26. Before, the menu is a button beside it.
  @ViewBuilder
  fileprivate func titleMenu(_ title: String, @ViewBuilder _ choices: @escaping () -> some View)
    -> some View
  {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        navigationTitle(title)
          .toolbarTitleMenu { choices() }
          .toolbar {
            ToolbarItem(placement: .largeTitle) {
              Menu {
                choices()
              } label: {
                HStack(spacing: 6) {
                  Text(title).font(.largeTitle.bold())
                  Image(systemName: "chevron.down").font(.headline).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .tint(.primary)
              .accessibilityIdentifier("show")
            }
          }
      } else {
        titleMenuButton(title, choices)
      }
    #else
      titleMenuButton(title, choices)
    #endif
  }

  private func titleMenuButton(_ title: String, _ choices: @escaping () -> some View) -> some View {
    navigationTitle(title)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu {
            choices()
          } label: {
            Label("Show", systemImage: "line.3.horizontal.decrease.circle")
          }
          .accessibilityIdentifier("show")
        }
      }
  }
}
