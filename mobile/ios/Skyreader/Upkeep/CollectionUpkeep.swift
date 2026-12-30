import SkyreaderKit
import SwiftUI

/// What's asked about a collection before it's changed.
struct CollectionPrompt {
  var renaming: ShelfCollection?
  /// What it's to be called, as typed so far.
  var name = ""
  var deleting: ShelfCollection?
  var isNaming = false

  mutating func startNew() {
    name = ""
    isNaming = true
  }
}

/// "Rename" and "Delete collection", for a menu.
struct CollectionActions: View {
  let collection: ShelfCollection
  @Binding var prompt: CollectionPrompt

  var body: some View {
    Button("Rename", systemImage: "pencil") {
      prompt.name = collection.name
      prompt.renaming = collection
    }
    Button("Delete collection", systemImage: "trash", role: .destructive) {
      prompt.deleting = collection
    }
  }
}

extension View {
  /// `made` hears of a new one, by its id.
  func asks(
    _ prompt: Binding<CollectionPrompt>, made: @escaping (String) -> Void = { _ in }
  ) -> some View {
    modifier(CollectionPrompts(prompt: prompt, made: made))
  }
}

private struct CollectionPrompts: ViewModifier {
  @Binding var prompt: CollectionPrompt
  let made: (String) -> Void
  @Environment(LibraryModel.self) private var model

  func body(content: Content) -> some View {
    content
      .alert("New collection", isPresented: $prompt.isNaming) {
        TextField("Name", text: $prompt.name).accessibilityIdentifier("new-collection-name")
        Button("Cancel", role: .cancel) {}
        Button("Create", action: create)
      }
      .alert(
        "Rename collection",
        isPresented: .init(
          get: { prompt.renaming != nil }, set: { if !$0 { prompt.renaming = nil } }),
        presenting: prompt.renaming
      ) { collection in
        TextField("Name", text: $prompt.name).accessibilityIdentifier("collection-name")
        Button("Cancel", role: .cancel) {}
        Button("Rename") { rename(collection) }
      }
      .confirmationDialog(
        "Delete “\(prompt.deleting?.name ?? "")”?",
        isPresented: .init(
          get: { prompt.deleting != nil }, set: { if !$0 { prompt.deleting = nil } }),
        titleVisibility: .visible, presenting: prompt.deleting
      ) { collection in
        Button("Delete collection", role: .destructive) {
          model.perform(.deleteCollection(id: collection.id))
        }
      } message: { _ in
        Text("What’s in it stays on your Shelf.")
      }
  }

  private func create() {
    let name = prompt.name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { return }
    guard model.library.hasRoomForCollections else {
      model.refusal = "You have as many collections as Skyreader can hold."
      return
    }
    guard name.utf16.count <= 100 else {
      model.refusal = "A collection’s name can have up to 100 characters."
      return
    }
    let id = model.newCollection(name)
    if model.library.collections[id] != nil { made(id) }
  }

  private func rename(_ collection: ShelfCollection) {
    let new = prompt.name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !new.isEmpty, new != collection.name else { return }
    if model.perform([.editCollection(id: collection.id, ["name": .string(new)])]) > 0,
      // Not one that was deleted on another device meanwhile.
      model.library.collections[collection.id] != nil
    {
      model.refusal = "A collection’s name can have up to 100 characters."
    }
  }
}
