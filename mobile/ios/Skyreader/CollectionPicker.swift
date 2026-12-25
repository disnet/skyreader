import SkyreaderKit
import SwiftUI

/// Which of the reader's collections a save is in.
struct CollectionPicker: View {
  let rkey: String
  let library: LibraryModel
  @State private var isNaming = false
  @State private var name = ""
  @Environment(\.dismiss) private var dismiss

  private var filed: [String] { library.library.saves[rkey]?.collections ?? [] }

  var body: some View {
    NavigationStack {
      List {
        ForEach(library.library.shelfCollections) { collection in
          let isIn = filed.contains(collection.id)
          Button {
            library.perform(.collect(collection: collection.id, save: rkey, on: !isIn))
          } label: {
            HStack {
              Text(collection.name).foregroundStyle(Color.primary)
              Spacer()
              if isIn { Image(systemName: "checkmark").fontWeight(.semibold) }
            }
            .contentShape(.rect)
          }
          .accessibilityAddTraits(isIn ? .isSelected : [])
        }
        Button("New collection", systemImage: "plus") {
          name = ""
          isNaming = true
        }
      }
      .navigationTitle("Collections")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .alert("New collection", isPresented: $isNaming) {
        TextField("Name", text: $name)
        Button("Create") { library.collect(rkey, inNew: name) }
          .disabled(name.allSatisfy(\.isWhitespace))
        Button("Cancel", role: .cancel) {}
      }
    }
    .presentationDetents([.medium, .large])
  }
}
