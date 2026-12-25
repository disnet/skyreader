import SkyreaderKit
import SwiftUI

/// What the reader keeps: a tile for each collection, or simply a list until there are any.
struct ShelfPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []

  var body: some View {
    NavigationStack(path: $opened) {
      // Not a Group: what follows would start over when the first collection comes.
      ZStack {
        if model.library.collections.isEmpty {
          CollectionList(id: nil) { opened = [.save($0.rkey)] }
        } else {
          tiles
        }
      }
      .leadingTitle("Shelf") { $0 }
      .toolbar { ToolbarItem(placement: .topBarTrailing) { AccountMenu(handle: handle) } }
      .opensSaves(of: model, $opened)
    }
  }

  private var tiles: some View {
    ScrollView {
      VStack(spacing: 12) {
        if let problem = model.problem {
          Text(problem).font(.subheadline).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        Button {
          opened = [.collection(nil)]
        } label: {
          EverythingTile(count: model.library.shelf.count)
        }
        CollectionGrid { opened = [.collection($0.id)] }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 16).padding(.vertical, 8)
    }
    .background(Color(.systemGroupedBackground))
    .refreshes(model)
  }
}

private struct CollectionGrid: View {
  let open: (ShelfCollection) -> Void
  @Environment(LibraryModel.self) private var model
  /// Two across on a phone, and one when the text is very large.
  @ScaledMetric(relativeTo: .headline) private var width = 150.0

  var body: some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: min(width, 300)), spacing: 12, alignment: .top)],
      spacing: 12
    ) {
      ForEach(model.library.shelfCollections) { collection in
        Button {
          open(collection)
        } label: {
          CollectionTile(name: collection.name, saves: model.library.saves(in: collection))
        }
      }
    }
  }
}

private struct EverythingTile: View {
  let count: Int

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "books.vertical").foregroundStyle(Color.accentColor)
        .accessibilityHidden(true)
      Text("Everything").font(.headline)
      Spacer()
      Text(count, format: .number).foregroundStyle(.secondary)
      Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
        .foregroundStyle(.tertiary).accessibilityHidden(true)
    }
    .padding(16)
    .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 22))
    .contentShape(.rect)
  }
}

/// A collection: the first pictures in it, its name, and how many it holds.
private struct CollectionTile: View {
  let name: String
  let saves: [Save]
  @Environment(LibraryModel.self) private var model
  /// Goes up when a picture turns out not to be there, for another to take its place.
  @State private var missed = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      art.frame(height: 88).frame(maxWidth: .infinity).background(Color(.tertiarySystemFill))
        .clipped()
      VStack(alignment: .leading, spacing: 4) {
        Text(name).font(.headline).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        Text(saves.count == 1 ? "1 save" : "\(saves.count) saves")
          .font(.footnote).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .padding(14)
    }
    .background(Color(.secondarySystemGroupedBackground))
    .clipShape(.rect(cornerRadius: 22))
    .contentShape(.rect)
  }

  @ViewBuilder private var art: some View {
    let _ = missed
    let pictured = Array(saves.lazy.filter { model.coverID(of: $0) != nil }.prefix(3))
    if pictured.isEmpty {
      HStack(spacing: 10) {
        ForEach(saves.firstOfEachSite(4)) { SiteIcon(save: $0).frame(width: 28, height: 28) }
      }
    } else {
      HStack(spacing: 2) { ForEach(pictured) { Cover(save: $0, isPlain: true) { missed += 1 } } }
    }
  }
}

/// A collection opened from its tile.
struct CollectionScreen: View {
  /// Nil for all that's on the Shelf.
  let id: String?
  @Binding var opened: [Opened]
  @Environment(LibraryModel.self) private var model

  var body: some View {
    CollectionList(id: id) { opened = [.collection(id), .save($0.rkey)] }
      .navigationTitle(id.map { model.library.collections[$0]?.name ?? "" } ?? "Everything")
      .navigationBarTitleDisplayMode(.inline)
      .onChange(of: isGone) { leaveIfGone() }
      .onAppear { leaveIfGone() }
  }

  private var isGone: Bool { id.map { model.library.collections[$0] == nil } ?? false }

  /// Deleted on another device. Not out of a save that's being read, but on coming back.
  private func leaveIfGone() {
    if isGone, opened.last == .collection(id) { opened = [] }
  }
}

private struct CollectionList: View {
  let id: String?
  let open: (Save) -> Void
  @Environment(LibraryModel.self) private var model

  var body: some View {
    SaveList(saves: saves, open: open) {
      SaveCard(save: $0, saysArchived: true)
    } nothing: {
      ContentUnavailableView(
        "Nothing here yet", systemImage: "books.vertical",
        description: id == nil
          ? Text("Swipe right on something to keep it on your Shelf.") : nil)
    }
  }

  private var saves: [Save] {
    guard let id else { return model.library.shelf }
    return model.library.collections[id].map(model.library.saves(in:)) ?? []
  }
}
