import SkyreaderKit
import SwiftUI

/// What the reader keeps: a tile for each collection, or simply a list until there are any.
struct ShelfPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []
  @State private var prompt = CollectionPrompt()
  @State private var picking = Picking()

  var body: some View {
    let all = model.library.shelf
    let saves = all.tagged(picking.tags)
    NavigationStack(path: $opened) {
      // Not a Group: what follows would start over when the first collection comes.
      ZStack {
        if model.library.collections.isEmpty {
          CollectionList(saves: saves, isAll: true, picking: $picking) {
            opened = [.save($0.rkey)]
          }
        } else {
          tiles
        }
      }
      .leadingTitle(picking.title(among: saves) ?? "Shelf") { $0 }
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          if model.library.collections.isEmpty {
            ListTools(saves: all, picking: $picking)
          }
          if !picking.isOn { AccountMenu(handle: handle) }
        }
      }
      .picks($picking, from: saves)
      // The first can be made for what's picked, which the tiles don't show.
      .onChange(of: model.library.collections.isEmpty) { picking = Picking() }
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
        CollectionGrid(prompt: $prompt) { opened = [.collection($0.id)] }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 16).padding(.vertical, 8)
    }
    .background(Color(.systemGroupedBackground))
    .refreshes(model)
    .asks($prompt)
  }
}

private struct CollectionGrid: View {
  @Binding var prompt: CollectionPrompt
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
        .contentShape(.contextMenuPreview, .rect(cornerRadius: 22))
        .contextMenu { CollectionActions(collection: collection, prompt: $prompt) }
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
  @State private var picking = Picking()
  @State private var prompt = CollectionPrompt()

  var body: some View {
    let collection = id.flatMap { model.library.collections[$0] }
    let all = collection.map(model.library.saves(in:)) ?? (id == nil ? model.library.shelf : [])
    let saves = all.tagged(picking.tags)
    CollectionList(saves: saves, isAll: id == nil, picking: $picking) {
      opened = [.collection(id), .save($0.rkey)]
    }
    .navigationTitle(
      picking.title(among: saves) ?? (id == nil ? "Everything" : collection?.name ?? "")
    )
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(picking.isOn)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        ListTools(saves: all, picking: $picking) {
          if let collection {
            Divider()
            CollectionActions(collection: collection, prompt: $prompt)
          }
        }
      }
    }
    .picks($picking, from: saves, in: collection)
    .asks($prompt)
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
  let saves: [Save]
  /// Of the whole Shelf.
  let isAll: Bool
  var picking: Binding<Picking>?
  let open: (Save) -> Void

  var body: some View {
    SaveList(saves: saves, picking: picking, open: open) {
      SaveCard(save: $0, saysArchived: true)
    } nothing: {
      ContentUnavailableView(
        "Nothing here yet", systemImage: "books.vertical",
        description: isAll
          ? Text("Swipe right on something to keep it on your Shelf.") : nil)
    }
  }
}
