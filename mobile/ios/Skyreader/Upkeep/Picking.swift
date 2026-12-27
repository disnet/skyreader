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
        let moved = picked.filter { $0.isArchived == areArchived }
        finish(
          .archive(save: "", !areArchived), toAll: moved,
          saying: areArchived ? "Moved to Inbox" : "Archived",
          undo: .archive(save: "", areArchived))
      }
      Spacer()
      if let collection {
        Button("Remove from collection", systemImage: "folder.badge.minus") {
          finish(
            .collect(collection: collection.id, save: "", on: false), toAll: picked,
            saying: "Removed", undo: .collect(collection: collection.id, save: "", on: true),
            // Back where they were, not at the end.
            and: .orderCollection(id: collection.id, saves: collection.saves))
        }
      } else {
        Button(
          areShelved ? "Take off Shelf" : "Add to Shelf",
          systemImage: areShelved ? "books.vertical.fill" : "books.vertical"
        ) {
          model.perform(.shelve(save: "", !areShelved), toAll: rkeys)
          picking.picked = nil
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

  private func finish(
    _ change: Change, toAll saves: [Save], saying done: String, undo: Change,
    and last: Change? = nil
  ) {
    let rkeys = saves.map(\.rkey)
    let model = model
    model.perform(change, toAll: rkeys)
    prompts.done = Done("\(done): \(saves.counted)") {
      model.perform(undo, toAll: rkeys)
      if let last { model.perform(last) }
    }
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
