import SkyreaderKit
import SwiftUI

/// Its two sides, by what they're called. It opens at the one it was left at.
enum ShelfSide: String, CaseIterable {
  static let key = "shelf-side"

  case collections = "Collections"
  case highlights = "Highlights"
}

/// Everything saved: a pile of all of it and one for each collection, or simply a list until
/// there are any. On its other side, what was highlighted in it.
struct ShelfPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []
  @State private var prompt = CollectionPrompt()
  @State private var picking = Picking()
  @State private var part = ShelfPart.all
  /// How often each has been asked for so far: the page comes back without being asked again.
  @State private var timesDoneShown = 0
  @State private var timesHighlightsShown = 0
  @AppStorage(ShelfSide.key) private var side = ShelfSide.collections
  @Environment(LibraryPrompts.self) private var prompts
  /// Two across on a phone, and one when the text is very large.
  @ScaledMetric(relativeTo: .headline) private var width = 140.0

  private var hasPiles: Bool {
    !model.library.collections.isEmpty || !model.library.kept.isEmpty
  }

  var body: some View {
    let all = model.library.shelf
    let tagged = all.tagged(picking.tags)
    let saves = tagged.only(part)
    NavigationStack(path: $opened) {
      // Not a Group: what follows would start over when the first collection comes.
      ZStack {
        if side == .highlights {
          HighlightList(opened: $opened)
        } else if hasPiles {
          piles
        } else {
          CollectionList(
            list: .everything, saves: saves, counts: tagged.counts, part: $part, picking: $picking
          ) {
            opened = [.save($0.rkey)]
          }
        }
      }
      .safeAreaInset(edge: .top, spacing: 0) { if !picking.isOn { sides } }
      .leadingTitle(picking.title(among: saves) ?? "Shelf") { $0 }
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          if side == .highlights {
            HighlightSortMenu()
          } else if !hasPiles {
            ListTools(saves: all.only(part), picking: $picking) {
              Divider()
              Button("New collection", systemImage: "folder.badge.plus") { prompt.startNew() }
            }
          }
          if !picking.isOn { AccountMenu(handle: handle) }
        }
      }
      .picks($picking, from: saves)
      .asks($prompt) { opened = [.collection($0)] }
      // The first can be made for what's picked, which the piles don't show.
      .onChange(of: hasPiles) { picking = Picking() }
      // At once too: this tab may not have been open before.
      .onChange(of: prompts.timesDoneShown, initial: true) { showDone() }
      .onChange(of: prompts.timesHighlightsShown, initial: true) { showHighlights() }
      .opensSaves(of: model, $opened)
    }
  }

  private var sides: some View {
    Picker("On your Shelf", selection: $side) {
      ForEach(ShelfSide.allCases, id: \.self) { Text(LocalizedStringKey($0.rawValue)) }
    }
    .pickerStyle(.segmented)
    .frame(maxWidth: 700)
    .padding(.horizontal, 20).padding(.vertical, 8)
    .frame(maxWidth: .infinity)
    .background(Color(.ground))
    .accessibilityIdentifier("shelf-sides")
  }

  private func showDone() {
    guard prompts.timesDoneShown > timesDoneShown else { return }
    timesDoneShown = prompts.timesDoneShown
    picking = Picking()
    if hasPiles {
      opened = [.done]
    } else {
      part = .done
      opened = []
    }
  }

  private func showHighlights() {
    guard prompts.timesHighlightsShown > timesHighlightsShown else { return }
    timesHighlightsShown = prompts.timesHighlightsShown
    picking = Picking()
    opened = prompts.isLookingBack ? [.lookBack] : []
  }

  private var piles: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        if let problem = model.problem {
          Text(problem).font(.subheadline).foregroundStyle(Color(.groundDim))
        }
        LazyVGrid(
          columns: [GridItem(.adaptive(minimum: min(width, 300)), spacing: 14, alignment: .top)],
          spacing: 24
        ) {
          button(.collection(nil)) { Pile(name: "Everything", saves: model.library.shelf) }
          ForEach(model.library.shelfCollections) { collection in
            button(.collection(collection.id)) {
              Pile(
                name: collection.name, saves: model.library.saves(in: collection),
                isPinned: collection.pinned)
            }
            .contextMenu { CollectionActions(collection: collection, prompt: $prompt) }
          }
          let kept = model.library.kept
          if !kept.isEmpty { button(.kept) { Pile(name: "Kept", saves: kept) } }
          Button {
            prompt.startNew()
          } label: {
            NewPile()
          }
          .accessibilityIdentifier("new-pile")
        }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 20).padding(.vertical, 8)
    }
    .background(Color(.ground))
    .refreshes(model)
  }

  private func button(_ list: Opened, @ViewBuilder _ pile: () -> some View) -> some View {
    Button {
      opened = [list]
    } label: {
      pile()
    }
  }
}

/// A collection as the web app shows it: a few of its covers on one another, its name, and how
/// many it holds.
private struct Pile: View {
  static let height = 136.0
  static let cornerRadius = 14.0

  let name: String
  let saves: [Save]
  var isPinned = false
  @Environment(LibraryModel.self) private var model
  /// Goes up when a picture turns out not to be there, for another to take its place.
  @State private var missed = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 11) {
      stack.frame(height: Self.height).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text(name).font(.headline).lineLimit(2).multilineTextAlignment(.leading)
          if isPinned {
            Image(systemName: "pin.fill").font(.caption2).foregroundStyle(Color(.groundDim))
              .accessibilityLabel("Pinned")
          }
        }
        Text(saves.isEmpty ? "Empty" : saves.count == 1 ? "1 save" : "\(saves.count) saves")
          .font(.footnote).foregroundStyle(Color(.groundDim))
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(.rect)
  }

  private var stack: some View {
    let covers = Array(covers.enumerated())
    return ZStack {
      if covers.isEmpty { EmptyPile() }
      // The first of them on top.
      ForEach(covers.reversed(), id: \.element.rkey) { under, save in
        cover(save).offset(x: 10 * Double(under), y: -9 * Double(under))
      }
    }
    .padding(.top, 18).padding(.trailing, 20)
  }

  /// Up to three, those with a picture before the rest (`pileCovers` on the web).
  private var covers: [Save] {
    let _ = missed
    let pictured = Array(saves.lazy.filter { model.coverID(of: $0) != nil }.prefix(3))
    guard pictured.count < 3 else { return pictured }
    let known = Set(pictured.map(\.rkey))
    return pictured + saves.lazy.filter { !known.contains($0.rkey) }.prefix(3 - pictured.count)
  }

  private func cover(_ save: Save) -> some View {
    ZStack(alignment: .topLeading) {
      Color(.chip)
      if model.coverID(of: save) != nil {
        Cover(save: save, isPlain: true) { missed += 1 }
      } else {
        // A book's own words, not the reader's to enlarge: the pile's name is under it.
        Text(save.displayTitle).font(.system(size: 13, weight: .semibold))
          .multilineTextAlignment(.leading).lineLimit(5).padding(12)
      }
    }
    .clipShape(.rect(cornerRadius: Self.cornerRadius, style: .continuous))
    .shadow(color: .black.opacity(0.14), radius: 4, y: 2)
  }
}

/// Where covers would be.
private struct EmptyPile: View {
  var body: some View {
    RoundedRectangle(cornerRadius: Pile.cornerRadius, style: .continuous)
      .strokeBorder(
        Color(.groundDim).opacity(0.55), style: StrokeStyle(lineWidth: 2, dash: [6, 5]))
  }
}

private struct NewPile: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 11) {
      EmptyPile()
        .overlay { Image(systemName: "plus").font(.title2.weight(.medium)) }
        .padding(.top, 18).padding(.trailing, 20)
        .frame(height: Pile.height).accessibilityHidden(true)
      Text("New collection").font(.headline).multilineTextAlignment(.leading)
    }
    .foregroundStyle(Color.accentColor)
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(.rect)
  }
}

/// A list opened from its pile.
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
