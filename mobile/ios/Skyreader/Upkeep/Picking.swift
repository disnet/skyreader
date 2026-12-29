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

  mutating func toggle(_ save: Save) {
    if picked?.remove(save.rkey) == nil { picked?.insert(save.rkey) }
  }
}

/// Beside a list's title: picking several of its saves, showing only some tags, and what else
/// can be done there. While picking, all of them or none, and Done.
struct ListTools<More: View>: View {
  /// All of the list, whatever tags it's narrowed to.
  let saves: [Save]
  @Binding var picking: Picking
  @ViewBuilder let more: More

  var body: some View {
    if let picked = picking.picked {
      let shown = saves.tagged(picking.tags)
      let hasAll = !shown.isEmpty && shown.allSatisfy { picked.contains($0.rkey) }
      Button(hasAll ? "None" : "All") {
        picking.picked = hasAll ? [] : Set(shown.map(\.rkey))
      }
      .accessibilityLabel(hasAll ? "Select none" : "Select all")
      Button("Done") { picking.picked = nil }.fontWeight(.semibold)
    } else {
      Menu {
        Button("Select", systemImage: "checkmark.circle") { picking.picked = [] }
          .disabled(saves.isEmpty)
        tags
        more
      } label: {
        Label(
          "List options",
          systemImage: picking.tags.isEmpty
            ? "ellipsis.circle" : "line.3.horizontal.decrease.circle.fill")
      }
      .accessibilityValue(picking.tags.isEmpty ? "" : "Filtered by tag")
      .accessibilityIdentifier("list-options")
    }
  }

  @ViewBuilder private var tags: some View {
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

extension ListTools where More == EmptyView {
  init(saves: [Save], picking: Binding<Picking>) {
    self.init(saves: saves, picking: picking) {}
  }
}

extension View {
  /// What can be done to the picked ones, in place of the tabs.
  func picks(
    _ picking: Binding<Picking>, from saves: [Save], in collection: ShelfCollection? = nil
  ) -> some View {
    modifier(PickedActions(picking: picking, saves: saves, collection: collection))
  }
}

private struct PickedActions: ViewModifier {
  @Binding var picking: Picking
  /// Those in the list. One that has left it since isn't picked any more.
  let saves: [Save]
  let collection: ShelfCollection?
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
        "Delete \(picked.counted) from your Library?", isPresented: $isDeleting,
        titleVisibility: .visible
      ) {
        Button("Delete \(picked.counted)", role: .destructive) {
          model.perform(.delete(save: ""), toAll: picked.map(\.rkey))
          picking.picked = nil
        }
      } message: {
        Text(
          picked.count == 1
            ? "It will be gone from all your devices." : "They will be gone from all your devices.")
      }
  }

  @ViewBuilder private func actions(_ picked: [Save]) -> some View {
    let rkeys = picked.map(\.rkey)
    let areArchived = !picked.isEmpty && picked.allSatisfy(\.isArchived)
    let areShelved = !picked.isEmpty && picked.allSatisfy(\.shelved)
    Group {
      Button(
        areArchived ? "Move to Inbox" : "Archive",
        systemImage: areArchived ? "tray.and.arrow.up" : "archivebox"
      ) {
        // Not those that were already, or undoing it would bring them back too.
        let rkeys = picked.filter { $0.isArchived == areArchived }.map(\.rkey)
        let places = model.desk.pieces.enumerated().filter { rkeys.contains($0.element) }
        let loose = model.desk.loose
        let model = model
        finish(areArchived ? "Moved to Inbox" : "Archived", rkeys) {
          .archive(save: $0, !areArchived)
        } undo: {
          model.perform(.archive(save: "", areArchived), toAll: rkeys)
          model.changeDesk { desk in
            for (place, rkey) in places { desk.putBack(rkey, at: place, loose: rkey == loose) }
          }
        }
      }
      Spacer()
      if let collection {
        Button("Remove from collection", systemImage: "folder.badge.minus") {
          let undo = refiling(rkeys, in: [collection])
          let model = model
          finish("Removed", rkeys) {
            .collect(collection: collection.id, save: $0, on: false)
          } undo: {
            model.perform(undo)
          }
        }
      } else {
        Button(
          areShelved ? "Take off Shelf" : "Add to Shelf",
          systemImage: areShelved ? "books.vertical.fill" : "books.vertical"
        ) {
          let rkeys = picked.filter { $0.shelved == areShelved }.map(\.rkey)
          // Off the Shelf is out of its collections as well.
          let undo =
            rkeys.map { Change.shelve(save: $0, areShelved) }
            + (areShelved ? refiling(rkeys, in: Array(model.library.collections.values)) : [])
          let model = model
          finish(areShelved ? "Off your Shelf" : "On your Shelf", rkeys) {
            .shelve(save: $0, !areShelved)
          } undo: {
            model.perform(undo)
          }
        }
      }
      Spacer()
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

  private func finish(
    _ done: String, _ rkeys: [String], change: (String) -> Change, undo: @escaping () -> Void
  ) {
    model.perform(rkeys.map(change))
    let saves = rkeys.count == 1 ? "1 save" : "\(rkeys.count.formatted()) saves"
    prompts.done = Done("\(done): \(saves)", undo: undo)
    picking.picked = nil
  }
}

extension [Save] {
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
private struct FilingSheet: View {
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
