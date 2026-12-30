import SkyreaderKit
import SwiftUI

/// Which of the reader's collections a save is in: each tap files it or takes it out at once.
struct CollectionPicker<Title: View, List: View>: View {
  let save: Save
  let library: LibraryModel
  let sides: Double
  /// Does something to the save.
  let perform: (Change) -> Void
  @ViewBuilder let title: Title
  @ViewBuilder let list: (AnyView) -> List
  @State private var sought = ""
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  private var typed: String { sought.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let found = library.library.shelfCollections(matching: sought)
    let pinned = found.filter(\.pinned)
    let others = found.filter { !$0.pinned }
    VStack(spacing: 0) {
      title
      FindField("Find or create a collection", text: $sought, id: "find-collection")
        .padding(.horizontal, sides)
      list(
        AnyView(
          // Not lazy: that would keep a row as it was drawn when it moves to the other section.
          VStack(alignment: .leading, spacing: 0) {
            newCollection(found)
            if !pinned.isEmpty { heading("Pinned") }
            ForEach(pinned) { row($0) }
            if !pinned.isEmpty, !others.isEmpty { heading("Others") }
            ForEach(others) { row($0) }
          }
          .padding(.horizontal, sides)))
    }
  }

  private func heading(_ title: LocalizedStringKey) -> some View {
    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
      .padding(.top, 14).padding(.bottom, 4)
      .accessibilityAddTraits(.isHeader)
  }

  private func row(_ collection: ShelfCollection) -> some View {
    let isIn = save.collections.contains(collection.id)
    return HStack(spacing: 0) {
      PickRow(
        name: collection.name, count: collection.saves.count, isIn: isIn,
        isFull: !isIn && collection.isFull
      ) {
        perform(.collect(collection: collection.id, save: save.rkey, on: !isIn))
      }
      Button {
        withAnimation(reducesMotion ? nil : .default) {
          library.perform(
            .editCollection(id: collection.id, ["pinned": .bool(!collection.pinned)]))
        }
      } label: {
        Image(systemName: collection.pinned ? "pin.fill" : "pin").font(.subheadline)
          .foregroundStyle(collection.pinned ? Color.accentColor : .secondary)
          .frame(width: 44, height: 44).contentShape(.rect)
      }
      .accessibilityLabel(collection.pinned ? "Unpin \(collection.name)" : "Pin \(collection.name)")
      .padding(.trailing, -12)
    }
  }

  /// What was looked for and isn't there can be made as it's typed.
  @ViewBuilder private func newCollection(_ found: [ShelfCollection]) -> some View {
    let isThere = found.contains { $0.name.localizedCaseInsensitiveCompare(typed) == .orderedSame }
    // A name can be no longer.
    if !library.library.hasRoomForCollections {
      Text("You have as many collections as Skyreader can hold.")
        .font(.footnote).foregroundStyle(.secondary).padding(.vertical, 12)
    } else if !typed.isEmpty, !isThere, typed.utf16.count <= 100 {
      CreateRow("Create “\(typed)”", id: "new-collection") {
        perform(.collect(collection: library.newCollection(typed), save: save.rkey, on: true))
        sought = ""
      }
    } else if typed.isEmpty, found.isEmpty {
      Text("No collections yet. Type a name to make one.")
        .font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 12)
    }
  }
}

/// A save's tags, among all those the reader has used.
struct TagPicker<Title: View, List: View>: View {
  let save: Save
  let library: LibraryModel
  let sides: Double
  let perform: (Change) -> Void
  @ViewBuilder let title: Title
  @ViewBuilder let list: (AnyView) -> List
  @State private var sought = ""
  /// Those it had when this was opened come first, and stay there when they're taken off.
  @State private var first: [String] = []

  private var typed: String { sought.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let known = library.library.tags(matching: sought)
    // A post that isn't saved yet can have some that the library doesn't know.
    let new = save.tags.filter { name in
      !known.contains { $0.name == name }
        && (typed.isEmpty || name.localizedCaseInsensitiveContains(typed))
    }
    let found = new.map { Tag(name: $0, count: 0) } + known
    let isThere = found.contains { $0.name.localizedCaseInsensitiveCompare(typed) == .orderedSame }
    let kept = first.map { name in found.first { $0.name == name } ?? Tag(name: name, count: 0) }
    VStack(spacing: 0) {
      title
      FindField("Find or create a tag", text: $sought, id: "find-tag")
        .textInputAutocapitalization(.never)
        .padding(.horizontal, sides)
      list(
        AnyView(
          LazyVStack(alignment: .leading, spacing: 0) {
            if !save.hasRoomForTags {
              Text("A save can’t have more tags than this.")
                .font(.footnote).foregroundStyle(.secondary).padding(.vertical, 12)
            } else if !isThere, Save.isTag(typed) {
              CreateRow("Create “\(typed)”", id: "new-tag") {
                perform(.tag(save: save.rkey, typed, on: true))
                sought = ""
              }
            } else if typed.isEmpty, found.isEmpty, first.isEmpty {
              Text("No tags yet. Type one to add it.")
                .font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 12)
            }
            if typed.isEmpty { ForEach(kept) { row($0) } }
            ForEach(typed.isEmpty ? found.filter { !first.contains($0.name) } : found) { row($0) }
          }
          .padding(.horizontal, sides)))
    }
    .onAppear { first = save.tags }
  }

  private func row(_ tag: Tag) -> some View {
    let isOn = save.tags.contains(tag.name)
    return PickRow(name: tag.name, count: tag.count, isIn: isOn) {
      perform(.tag(save: save.rkey, tag.name, on: !isOn))
    }
    .disabled(!isOn && !save.hasRoomForTags)
  }
}

struct FindField: View {
  let prompt: LocalizedStringKey
  @Binding var text: String
  let id: String
  /// Ready to be typed in as soon as it's there.
  let isReady: Bool
  /// It takes links.
  let offersPaste: Bool
  @FocusState private var isTyping: Bool

  init(
    _ prompt: LocalizedStringKey, text: Binding<String>, id: String, isReady: Bool = false,
    offersPaste: Bool = false
  ) {
    self.prompt = prompt
    _text = text
    self.id = id
    self.isReady = isReady
    self.offersPaste = offersPaste
  }

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
      TextField(prompt, text: $text)
        .submitLabel(.done)
        .textInputAutocapitalization(offersPaste ? .never : nil)
        .autocorrectionDisabled(offersPaste)
        .keyboardType(offersPaste ? .webSearch : .default)
        .focused($isTyping)
        .onAppear { if isReady { isTyping = true } }
        .accessibilityIdentifier(id)
      if !text.isEmpty {
        Button("Clear", systemImage: "xmark.circle.fill") { text = "" }
          .labelStyle(.iconOnly).foregroundStyle(.secondary)
      } else if offersPaste {
        PasteLink(text: $text)
      }
    }
    .padding(.leading, 14).padding(.trailing, offersPaste && text.isEmpty ? 4 : 14).frame(
      minHeight: 44
    )
    .background(Color(.chip), in: .capsule)
    .padding(.bottom, 4)
  }
}

private struct CreateRow: View {
  let title: String
  let id: String
  let create: () -> Void

  init(_ title: String, id: String, create: @escaping () -> Void) {
    self.title = title
    self.id = id
    self.create = create
  }

  var body: some View {
    Button(action: create) {
      HStack(spacing: 12) {
        Image(systemName: "plus.circle").font(.title3)
        Text(title).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .foregroundStyle(Color.accentColor)
      .padding(.vertical, 6).frame(minHeight: 46).contentShape(.rect)
    }
    .accessibilityIdentifier(id)
  }
}

/// A collection or a tag, and whether it has the save.
private struct PickRow: View {
  let name: String
  let count: Int
  let isIn: Bool
  var isFull = false
  let toggle: () -> Void

  var body: some View {
    Button(action: toggle) {
      HStack(spacing: 12) {
        Image(systemName: isIn ? "checkmark.circle.fill" : "circle").font(.title3)
          .foregroundStyle(isIn ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.secondary))
        Text(name).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        if isFull {
          Text("Full").foregroundStyle(.secondary)
        } else {
          Text(count, format: .number).foregroundStyle(.secondary)
        }
      }
      .padding(.vertical, 6).frame(minHeight: 46)
      .contentShape(.rect)
    }
    .disabled(isFull)
    .accessibilityLabel(name)
    .accessibilityValue(isFull ? "Full" : "")
    .accessibilityAddTraits(isIn ? .isSelected : [])
  }
}
