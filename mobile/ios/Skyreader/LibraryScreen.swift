import SafariServices
import SkyreaderKit
import SwiftUI

/// Everything saved: the Queue to read next, and the Shelf to keep.
struct LibraryScreen: View {
  private enum Place: String, CaseIterable {
    case queue = "Queue"
    case shelf = "Shelf"
  }

  let reader: Reader
  @Environment(Session.self) private var session
  @SceneStorage("place") private var place = Place.queue
  @State private var showsArchive = false
  /// One of the Shelf's collections, or all of it.
  @State private var collectionID: String?
  @State private var opened: Page?
  @State private var deleting: Save?
  @State private var isSigningOut = false
  @State private var isLosingChanges = false
  @State private var loadFailed = false

  private var model: LibraryModel { reader.library }
  private var collection: ShelfCollection? {
    collectionID.flatMap { model.library.collections[$0] }
  }

  private var saves: [Save] {
    switch place {
    case .queue: showsArchive ? model.library.archive : model.library.inbox
    case .shelf: collection.map(model.library.saves(in:)) ?? model.library.shelf
    }
  }

  var body: some View {
    NavigationStack {
      list
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .refreshable { await model.sync() }
    }
    .task {
      do {
        try await model.load()
        await model.sync()
      } catch {
        loadFailed = true
      }
    }
    .sheet(item: $opened) { SafariView(url: $0.url).ignoresSafeArea() }
    .alert(
      "That didn’t work",
      isPresented: .init(get: { model.refusal != nil }, set: { _ in model.refusal = nil })
    ) {
    } message: {
      Text(model.refusal ?? "")
    }
    .confirmationDialog(
      "Delete from your Library?",
      isPresented: .init(get: { deleting != nil }, set: { _ in deleting = nil }),
      titleVisibility: .visible, presenting: deleting
    ) { save in
      Button("Delete", role: .destructive) { model.perform(.delete(save: save.rkey)) }
    } message: { save in
      Text("“\(save.displayTitle)” will be gone from all your devices.")
    }
    .confirmationDialog("Sign out?", isPresented: $isSigningOut, titleVisibility: .visible) {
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

  private var title: String {
    switch place {
    case .queue: showsArchive ? "Archive" : "Queue"
    case .shelf: collection?.name ?? "Shelf"
    }
  }

  private var list: some View {
    let saves = saves
    return List {
      if let problem = model.problem {
        Text(problem).font(.subheadline).foregroundStyle(.secondary)
      }
      ForEach(saves) { save in
        SaveRow(save: save, isOnShelfPage: place == .shelf) { open(save) }
          .swipeActions(edge: .trailing, allowsFullSwipe: true) { archiveButton(save) }
          .swipeActions(edge: .leading, allowsFullSwipe: true) { shelveButton(save) }
          .contextMenu {
            archiveButton(save)
            shelveButton(save)
            if let url = save.webURL { ShareLink(item: url) }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = save }
          }
      }
    }
    .listStyle(.plain)
    .overlay { if saves.isEmpty { emptyState } }
  }

  @ViewBuilder private var emptyState: some View {
    if loadFailed {
      ContentUnavailableView(
        "Couldn’t open your Library", systemImage: "exclamationmark.triangle",
        description: Text("Your phone may be out of space."))
    } else if !model.isLoaded || (model.isSyncing && !model.hasSynced) {
      ProgressView("Getting your Library…")
    } else if !model.hasSynced {
      ContentUnavailableView(
        "No connection", systemImage: "wifi.slash",
        description: Text("Your Library arrives when you’re back online. Pull down to try again."))
    } else {
      switch place {
      case .queue where showsArchive:
        ContentUnavailableView(
          "Nothing archived", systemImage: "archivebox",
          description: Text("What you’ve finished with goes here."))
      case .queue:
        ContentUnavailableView(
          "Nothing to read", systemImage: "tray",
          description: Text("What you save in Skyreader lands here."))
      case .shelf:
        ContentUnavailableView(
          "Nothing here yet", systemImage: "books.vertical",
          description: Text("Swipe right on something to keep it on your Shelf."))
      }
    }
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItem(placement: .principal) {
      Picker("Library", selection: $place) {
        ForEach(Place.allCases, id: \.self) { Text($0.rawValue) }
      }
      .pickerStyle(.segmented)
      .fixedSize()
    }
    ToolbarItem(placement: .topBarLeading) {
      Menu {
        switch place {
        case .queue:
          Picker("Show", selection: $showsArchive) {
            Label("Inbox", systemImage: "tray").tag(false)
            Label("Archive", systemImage: "archivebox").tag(true)
          }
        case .shelf:
          Picker("Show", selection: $collectionID) {
            Label("Everything", systemImage: "books.vertical").tag(String?.none)
            ForEach(model.library.orderedCollections) { Text($0.name).tag(String?.some($0.id)) }
          }
        }
      } label: {
        Label("Show", systemImage: "line.3.horizontal.decrease")
          .symbolVariant(isNarrowed ? .circle.fill : .circle)
      }
    }
    ToolbarItem(placement: .topBarTrailing) {
      Menu {
        Section(reader.handle) {
          Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right") {
            isSigningOut = true
          }
        }
      } label: {
        Label("Account", systemImage: "person.crop.circle")
      }
    }
  }

  private var isNarrowed: Bool { place == .queue ? showsArchive : collection != nil }

  private func archiveButton(_ save: Save) -> some View {
    Button(
      save.isArchived ? "Move to Inbox" : "Archive",
      systemImage: save.isArchived ? "tray.and.arrow.up" : "archivebox"
    ) {
      model.perform(.archive(save: save.rkey, !save.isArchived))
    }
    .tint(.accentColor)
  }

  private func shelveButton(_ save: Save) -> some View {
    Button(
      save.shelved ? "Take off Shelf" : "Add to Shelf",
      systemImage: save.shelved ? "books.vertical.fill" : "books.vertical"
    ) {
      model.perform(.shelve(save: save.rkey, !save.shelved))
    }
    .tint(.gray)
  }

  /// The page itself, until the app has its own reader.
  private func open(_ save: Save) {
    if let url = save.webURL { opened = Page(url: url) }
  }
}

private struct SaveRow: View {
  let save: Save
  let isOnShelfPage: Bool
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 4) {
        Text(save.displayTitle).font(.headline).lineLimit(3)
        Text(details).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.vertical, 4)
  }

  private var details: String {
    var parts = [save.byline]
    if save.kind == .pdf { parts.append("PDF") }
    if save.kind == .book { parts.append("Book") }
    if let read = save.fractionRead, read < 0.97 {
      parts.append("\(read.formatted(.percent.precision(.fractionLength(0)))) read")
    } else if let minutes = save.minutes {
      parts.append("\(minutes) min")
    }
    if isOnShelfPage {
      if save.isArchived { parts.append("Archived") }
    } else if save.shelved {
      parts.append("On Shelf")
    }
    return parts.compactMap { $0 }.joined(separator: " · ")
  }
}

extension Save {
  /// Its page, if it has one: an uploaded file doesn't.
  fileprivate var webURL: URL? {
    URL(string: url).flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil }
  }
}

private struct Page: Identifiable {
  let url: URL
  var id: URL { url }
}

private struct SafariView: UIViewControllerRepresentable {
  let url: URL

  func makeUIViewController(context: Context) -> SFSafariViewController {
    SFSafariViewController(url: url)
  }

  func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
