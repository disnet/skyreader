import SkyreaderKit
import SwiftUI

/// Everything saved: a tile for all of it and one for each collection, or simply a list until
/// there are any.
struct ShelfPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []
  @State private var prompt = CollectionPrompt()
  @State private var picking = Picking()
  @State private var part = ShelfPart.all
  @Environment(LibraryPrompts.self) private var prompts

  private var hasTiles: Bool {
    !model.library.collections.isEmpty || !model.library.kept.isEmpty
  }

  var body: some View {
    let all = model.library.shelf
    let tagged = all.tagged(picking.tags)
    let saves = tagged.only(part)
    NavigationStack(path: $opened) {
      // Not a Group: what follows would start over when the first collection comes.
      ZStack {
        if hasTiles {
          tiles
        } else {
          CollectionList(
            list: .everything, saves: saves, counts: tagged.counts, part: $part, picking: $picking
          ) {
            opened = [.save($0.rkey)]
          }
        }
      }
      .leadingTitle(picking.title(among: saves) ?? "Shelf") { $0 }
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          if !hasTiles {
            ListTools(saves: all.only(part), picking: $picking)
          }
          if !picking.isOn { AccountMenu(handle: handle) }
        }
      }
      .picks($picking, from: saves)
      // The first can be made for what's picked, which the tiles don't show.
      .onChange(of: hasTiles) { picking = Picking() }
      // At once too: this tab may not have been open before.
      .onChange(of: prompts.timesDoneShown, initial: true) { showDone() }
      .opensSaves(of: model, $opened)
    }
  }

  private func showDone() {
    guard prompts.timesDoneShown > 0 else { return }
    picking = Picking()
    if hasTiles {
      opened = [.done]
    } else {
      part = .done
      opened = []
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
          WideTile(
            name: "Everything", icon: "books.vertical", count: model.library.saves.count)
        }
        CollectionGrid(prompt: $prompt) { opened = [.collection($0.id)] }
        let kept = model.library.kept
        if !kept.isEmpty {
          Button {
            opened = [.kept]
          } label: {
            WideTile(name: "Kept", icon: "tray.full", count: kept.count)
          }
        }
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

private struct WideTile: View {
  let name: LocalizedStringKey
  let icon: String
  let count: Int

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: icon).foregroundStyle(Color.accentColor)
        .accessibilityHidden(true)
      Text(name).font(.headline)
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

/// A list opened from its tile.
struct CollectionScreen: View {
  enum List: Equatable {
    case everything, kept
    case collection(String)
  }

  let list: List
  @State var part = ShelfPart.all
  @Binding var opened: [Opened]
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  @State private var picking = Picking()
  @State private var prompt = CollectionPrompt()

  private var collection: ShelfCollection? {
    if case .collection(let id) = list { model.library.collections[id] } else { nil }
  }

  private var all: [Save] {
    switch list {
    case .everything: model.library.shelf
    case .kept: model.library.kept
    case .collection: collection.map(model.library.saves(in:)) ?? []
    }
  }

  private var title: String {
    switch list {
    case .everything: "Everything"
    case .kept: "Kept"
    case .collection: collection?.name ?? ""
    }
  }

  var body: some View {
    let all = all
    let tagged = all.tagged(picking.tags)
    let saves = tagged.only(part)
    CollectionList(
      list: list, saves: saves, counts: tagged.counts, part: $part, picking: $picking
    ) {
      opened = opened.prefix(1) + [Opened.save($0.rkey)]
    }
    .navigationTitle(picking.title(among: saves) ?? title)
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(picking.isOn)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        ListTools(saves: all.only(part), picking: $picking) {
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
    // Asked for again, it may be open already, at another part.
    .onChange(of: prompts.timesDoneShown) {
      guard opened.first == .done else { return }
      part = .done
      picking = Picking()
    }
    .onAppear { leaveIfGone() }
  }

  private var isGone: Bool {
    if case .collection = list { collection == nil } else { false }
  }

  /// Deleted on another device. Not out of a save that's being read, but on coming back.
  private func leaveIfGone() {
    if isGone, case .collection = opened.last { opened = [] }
  }
}

private struct CollectionList: View {
  let list: CollectionScreen.List
  let saves: [Save]
  let counts: [ShelfPart: Int]
  @Binding var part: ShelfPart
  var picking: Binding<Picking>?
  let open: (Save) -> Void

  private var nothing: LocalizedStringKey {
    switch part {
    case .all: "Nothing here yet"
    case .toRead: "Nothing left to read"
    case .done: "Nothing done yet"
    }
  }

  var body: some View {
    SaveList(
      saves: saves, picking: picking,
      note: list == .kept
        ? """
        What you put on your Shelf by hand. Everything you save is on it now, so these are here \
        until you add them to a collection, or take them out of Kept.
        """
        : nil,
      part: $part, counts: counts, isKept: list == .kept, open: open
    ) {
      SaveCard(save: $0, saysDone: true)
    } nothing: {
      ContentUnavailableView(
        nothing, systemImage: "books.vertical",
        description: list == .everything && part == .all
          ? Text("Everything you save is here, read or not.") : nil)
    }
  }
}

extension [Save] {
  fileprivate var counts: [ShelfPart: Int] {
    let done = count(where: \.isArchived)
    return [.all: count, .toRead: count - done, .done: done]
  }
}
