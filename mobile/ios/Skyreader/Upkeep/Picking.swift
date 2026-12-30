import SkyreaderKit
import SwiftUI

/// What a list is narrowed to, and which of its saves the reader has picked to do something to.
struct Picking {
  /// Only what has any of these tags. None for everything.
  var tags: Set<String> = []
  /// rkeys, while the reader is picking.
  var picked: Set<String>?

  var isOn: Bool { picked != nil }

  /// For the list's title while picking.
  func title(among saves: [Save]) -> String? {
    guard let picked else { return nil }
    let count = saves.count { picked.contains($0.rkey) }
    return count == 0 ? "Select" : "\(count) selected"
  }

  /// Said of the menu that narrows it.
  var filterValue: String { tags.isEmpty ? "" : "Filtered by tag" }

  mutating func toggle(_ save: Save) {
    if picked?.remove(save.rkey) == nil { picked?.insert(save.rkey) }
  }
}

/// Beside a list's title: what it can show, picking several of its saves, and what else can be
/// done there. While picking, `PickingTools`.
struct ListTools<More: View>: View {
  /// All of the list, whatever tags it's narrowed to.
  let saves: [Save]
  @Binding var picking: Picking
  @ViewBuilder let more: More

  var body: some View {
    if picking.isOn {
      PickingTools(saves: saves, picking: $picking)
    } else {
      Menu {
        ListChoices(saves: saves, picking: $picking)
        more
      } label: {
        Label(
          "List options",
          systemImage: picking.tags.isEmpty
            ? "ellipsis.circle" : "line.3.horizontal.decrease.circle.fill")
      }
      .accessibilityValue(picking.filterValue)
      .accessibilityIdentifier("list-options")
    }
  }
}

/// All of them or none, and Cancel.
struct PickingTools: View {
  let saves: [Save]
  @Binding var picking: Picking

  var body: some View {
    let shown = saves.tagged(picking.tags)
    let hasAll = !shown.isEmpty && shown.allSatisfy { picking.picked?.contains($0.rkey) == true }
    Button(hasAll ? "None" : "All") {
      picking.picked = hasAll ? [] : Set(shown.map(\.rkey))
    }
    .accessibilityLabel(hasAll ? "Select none" : "Select all")
    Button("Cancel") { picking.picked = nil }
  }
}

/// For a menu: picking several, and showing only some tags.
struct ListChoices: View {
  let saves: [Save]
  @Binding var picking: Picking

  var body: some View {
    Button("Select", systemImage: "checkmark.circle") { picking.picked = [] }
      .disabled(saves.isEmpty)
    let used = saves.tagsUsed
    if !used.isEmpty || !picking.tags.isEmpty {
      Menu("Filter by tag", systemImage: "tag") {
        if !picking.tags.isEmpty {
          Button("Show everything") { picking.tags = [] }
          Divider()
        }
        ForEach(used) { tag in
          Toggle(
            isOn: .init(
              get: { picking.tags.contains(tag.name) },
              set: { isOn in
                if isOn { picking.tags.insert(tag.name) } else { picking.tags.remove(tag.name) }
              })
          ) {
            Text(verbatim: tag.name)
          }
        }
      }
    }
  }
}

extension View {
  /// What can be done to the picked ones, in place of the tabs.
  func picks(
    _ picking: Binding<Picking>, from saves: [Save], in collection: ShelfCollection? = nil,
    offersShelf: Bool = false
  ) -> some View {
    modifier(
      PickedActions(
        picking: picking, saves: saves, collection: collection, offersShelf: offersShelf))
  }
}

private struct PickedActions: ViewModifier {
  @Binding var picking: Picking
  /// Those in the list. One that has left it since isn't picked any more.
  let saves: [Save]
  let collection: ShelfCollection?
  /// What's done with leaves this list, and is on the Shelf.
  let offersShelf: Bool
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  @State private var filing: Filing?
  @State private var isDeleting = false

  private var picked: [Save] { saves.filter { picking.picked?.contains($0.rkey) == true } }

  func body(content: Content) -> some View {
    let picked = picked
    content
      .toolbar(picking.isOn ? .hidden : .automatic, for: .tabBar)
      .toolbar {
        if picking.isOn {
          ToolbarItemGroup(placement: .bottomBar) { actions(picked) }
        }
      }
      .sheet(item: $filing) { FilingSheet(filing: $0) }
      .confirmationDialog(
        "Delete \(picked.counted)?", isPresented: $isDeleting,
        titleVisibility: .visible
      ) {
        Button("Delete \(picked.counted)", role: .destructive) {
          prompts.delete(picked.map(\.rkey), in: model)
          picking.picked = nil
        }
      } message: {
        let them = picked.count == 1 ? "It" : "They"
        Text(
          model.isBacked == true
            ? "\(them) will be gone for good, from Semble or Margin too."
            : "\(them) will be gone from all your devices.")
      }
  }

  @ViewBuilder private func actions(_ picked: [Save]) -> some View {
    let rkeys = picked.map(\.rkey)
    let areArchived = !picked.isEmpty && picked.allSatisfy(\.isArchived)
    Group {
      Button(
        areArchived ? "Put back in the Queue" : "Done",
        systemImage: areArchived ? "tray.and.arrow.up" : "checkmark"
      ) {
        // Not those that were already, or undoing it would bring them back too.
        let rkeys = picked.filter { $0.isArchived == areArchived }.map(\.rkey)
        let places = model.desk.pieces.enumerated().filter { rkeys.contains($0.element) }
        let loose = model.desk.loose
        let model = model
        let undo: () -> Void = {
          model.perform(.archive(save: "", areArchived), toAll: rkeys)
          model.changeDesk { desk in
            for (place, rkey) in places { desk.putBack(rkey, at: place, loose: rkey == loose) }
          }
        }
        finish(
          rkeys.map { .archive(save: $0, !areArchived) },
          saying: areArchived
            ? Done("Back in your Queue: \(rkeys.counted)", undo: undo)
            : .finished(rkeys.count, offersShelf: offersShelf, undo: undo))
      }
      Spacer()
      if let collection {
        Button("Remove from collection", systemImage: "folder.badge.minus") {
          let undo = refiling(rkeys, in: [collection])
          let model = model
          finish(
            rkeys.map { .collect(collection: collection.id, save: $0, on: false) },
            saying: Done("Removed: \(rkeys.counted)") { model.perform(undo) })
        }
        Spacer()
      }
      Button("Collections", systemImage: "folder.badge.plus") {
        filing = Filing(kind: .collections, rkeys: rkeys)
      }
      Spacer()
      Button("Tags", systemImage: "tag") { filing = Filing(kind: .tags, rkeys: rkeys) }
      Spacer()
      Button("Delete", systemImage: "trash", role: .destructive) { isDeleting = true }
    }
    .labelStyle(.iconOnly)
    .disabled(picked.isEmpty)
  }

  /// What puts these back in the collections they're in, where they were.
  private func refiling(_ rkeys: [String], in collections: [ShelfCollection]) -> [Change] {
    let moved = Set(rkeys)
    return collections.flatMap { collection -> [Change] in
      let there = collection.saves.filter(moved.contains)
      guard !there.isEmpty else { return [] }
      return there.map { Change.collect(collection: collection.id, save: $0, on: true) }
        + [Change.orderCollection(id: collection.id, saves: collection.saves)]
    }
  }

  private func finish(_ changes: [Change], saying done: Done) {
    model.perform(changes)
    prompts.done = done
    picking.picked = nil
  }
}

extension Array {
  /// Of saves, or their rkeys.
  fileprivate var counted: String { count == 1 ? "1 save" : "\(count.formatted()) saves" }
}

struct Filing: Identifiable {
  enum Kind { case collections, tags }
  let id = UUID()
  let kind: Kind
  let rkeys: [String]
}

/// The collections or tags of several saves at once. What's ticked, all of them have; a tap gives
/// it to all of them, or takes it from all.
struct FilingSheet: View {
  let filing: Filing
  @Environment(LibraryModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  /// How many the last tap couldn't be done to.
  @State private var missed = 0

  var body: some View {
    let saves = filing.rkeys.compactMap { model.library.saves[$0] }
    NavigationStack {
      Group {
        if let one = saves.asOne {
          switch filing.kind {
          case .collections:
            CollectionPicker(save: one, library: model, sides: 20, perform: perform) {
              note("The collection is full")
            } list: {
              list($0)
            }
          case .tags:
            TagPicker(save: one, library: model, sides: 20, perform: perform) {
              note("A save can have up to 10 tags")
            } list: {
              list($0)
            }
          }
        }
      }
      .buttonStyle(.plain)
      .frame(maxHeight: .infinity, alignment: .top)
      .padding(.top, 8)
      .navigationTitle(
        "\(filing.kind == .tags ? "Tags" : "Collections") for \(saves.counted)"
      )
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
  }

  private func perform(_ change: Change) {
    missed = model.perform(change, toAll: filing.rkeys)
  }

  @ViewBuilder private func note(_ reason: String) -> some View {
    if missed > 0 {
      Text("\(reason), so \(missed) of these didn’t get it.")
        .font(.footnote).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20).padding(.bottom, 8)
    }
  }

  private func list(_ rows: AnyView) -> some View {
    ScrollView { rows.padding(.bottom, 16) }.scrollDismissesKeyboard(.interactively)
  }
}
