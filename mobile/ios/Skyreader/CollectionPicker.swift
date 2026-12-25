import SkyreaderKit
import SwiftUI

/// Which of the reader's collections a save is in: each tap files it or takes it out at once.
struct CollectionPicker: View {
  let rkey: String
  let library: LibraryModel
  @FocusState.Binding var isSearching: Bool
  @State private var sought = ""
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  @State private var isNaming = false
  @State private var name = ""

  private var filed: [String] { library.library.saves[rkey]?.collections ?? [] }
  private var typed: String { sought.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let found = library.library.shelfCollections(matching: sought)
    let pinned = found.filter(\.pinned)
    let others = found.filter { !$0.pinned }
    VStack(spacing: 0) {
      searchField
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if !pinned.isEmpty { heading("Pinned") }
          ForEach(pinned) { row($0) }
          if !pinned.isEmpty, !others.isEmpty { heading("Other collections") }
          ForEach(others) { row($0) }
          newCollection(found)
        }
        .padding(.horizontal, 20).padding(.bottom, 12)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .buttonStyle(.plain)
    .sensoryFeedback(.selection, trigger: filed)
    .alert("New collection", isPresented: $isNaming) {
      TextField("Name", text: $name)
      Button("Create") { library.collect(rkey, inNew: name) }
        .disabled(name.allSatisfy(\.isWhitespace))
      Button("Cancel", role: .cancel) {}
    }
  }

  private var searchField: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
      TextField("Find or create a collection", text: $sought)
        .focused($isSearching)
        .submitLabel(.done)
        .accessibilityIdentifier("find-collection")
      if !sought.isEmpty {
        Button("Clear", systemImage: "xmark.circle.fill") { sought = "" }
          .labelStyle(.iconOnly).foregroundStyle(.secondary)
      }
    }
    .padding(.horizontal, 12).frame(minHeight: 40)
    .background(Color(.tertiarySystemFill), in: .capsule)
    .padding(.horizontal, 16).padding(.bottom, 4)
  }

  private func heading(_ title: LocalizedStringKey) -> some View {
    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
      .padding(.top, 14).padding(.bottom, 4)
      .accessibilityAddTraits(.isHeader)
  }

  private func row(_ collection: ShelfCollection) -> some View {
    let isIn = filed.contains(collection.id)
    let isFull = !isIn && collection.isFull
    return Button {
      library.perform(.collect(collection: collection.id, save: rkey, on: !isIn))
    } label: {
      HStack(spacing: 12) {
        Image(systemName: isIn ? "checkmark.circle.fill" : "circle").font(.title3)
          .foregroundStyle(isIn ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.tertiary))
        Text(collection.name).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        if collection.pinned {
          Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary)
        }
        if isFull {
          Text("Full").foregroundStyle(.secondary)
        } else {
          Text(collection.saves.count, format: .number).foregroundStyle(.secondary)
        }
      }
      .padding(.vertical, 6).frame(minHeight: 46)
      .contentShape(.rect)
    }
    .disabled(isFull)
    .accessibilityLabel(collection.name)
    .accessibilityValue(isFull ? "Full" : collection.pinned ? "Pinned" : "")
    .accessibilityAddTraits(isIn ? .isSelected : [])
    .contentShape(.contextMenuPreview, .rect(cornerRadius: 12))
    .contextMenu {
      Button(
        collection.pinned ? "Unpin" : "Pin to top",
        systemImage: collection.pinned ? "pin.slash" : "pin"
      ) {
        withAnimation(reducesMotion ? nil : .default) {
          library.perform(
            .editCollection(id: collection.id, ["pinned": .bool(!collection.pinned)]))
        }
      }
    }
  }

  /// What was looked for and isn't there can be made as it's typed.
  @ViewBuilder private func newCollection(_ found: [ShelfCollection]) -> some View {
    let isThere = found.contains { $0.name.localizedCaseInsensitiveCompare(typed) == .orderedSame }
    // A name can be no longer.
    if !library.library.hasRoomForCollections {
      Text("You have as many collections as Skyreader can hold.")
        .font(.footnote).foregroundStyle(.secondary).padding(.vertical, 12)
    } else if !isThere, typed.utf16.count <= 100 {
      Button {
        if typed.isEmpty {
          name = ""
          isNaming = true
        } else {
          library.collect(rkey, inNew: typed)
          sought = ""
        }
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "plus.circle").font(.title3)
          Text(typed.isEmpty ? "New collection" : "Create “\(typed)”").lineLimit(2)
            .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
        }
        .foregroundStyle(Color.accentColor)
        .padding(.vertical, 6).frame(minHeight: 46).contentShape(.rect)
      }
      .accessibilityIdentifier("new-collection")
    }
  }
}
