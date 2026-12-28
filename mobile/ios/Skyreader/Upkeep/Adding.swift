import CoreTransferable
import SkyreaderKit
import SwiftUI
import UniformTypeIdentifiers

/// "Add", for a link or a file that isn't open anywhere to be shared from.
struct AddMenu: View {
  @Binding var adding: Adding?

  var body: some View {
    Menu {
      Button("Add a link", systemImage: "link") { adding = .link }
      Button("Choose a PDF or EPUB", systemImage: "doc") { adding = .file }
    } label: {
      Label("Add", systemImage: "plus")
    }
  }
}

enum Adding { case link, file }

extension View {
  /// `open` is for a link that's in the library already.
  func adds(_ adding: Binding<Adding?>, open: @escaping (Save) -> Void) -> some View {
    modifier(Adds(adding: adding, open: open))
  }
}

private struct Adds: ViewModifier {
  @Binding var adding: Adding?
  let open: (Save) -> Void
  @Environment(LibraryModel.self) private var model

  func body(content: Content) -> some View {
    content
      .sheet(isPresented: isShown(.link)) { LinkSheet(open: open) }
      .fileImporter(
        isPresented: isShown(.file), allowedContentTypes: [.pdf, .epub],
        allowsMultipleSelection: true
      ) { result in
        guard case .success(let files) = result else { return }
        let model = model
        Task {
          let opened = files.filter { $0.startAccessingSecurityScopedResource() }
          await model.add(files: files)
          opened.forEach { $0.stopAccessingSecurityScopedResource() }
        }
      }
  }

  private func isShown(_ kind: Adding) -> Binding<Bool> {
    .init(get: { adding == kind }, set: { if !$0, adding == kind { adding = nil } })
  }
}

private struct LinkSheet: View {
  let open: (Save) -> Void
  @Environment(LibraryModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var hasFailed = false
  @FocusState private var isTyping: Bool

  private var link: String? { SharedPage.address(in: text) }
  private var there: Save? { link.flatMap(model.save(of:)) }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          HStack {
            TextField("Link", text: $text)
              .keyboardType(.URL).textContentType(.URL).submitLabel(.done)
              .textInputAutocapitalization(.never).autocorrectionDisabled()
              .focused($isTyping)
              .onSubmit(finish)
              .accessibilityIdentifier("link")
            // One of the system's, so pasting asks for nothing.
            PasteButton(payloadType: PastedLink.self) { pasted in
              let link = pasted.first?.text
              Task { @MainActor in if let link { text = link } }
            }
            .labelStyle(.iconOnly).buttonBorderShape(.capsule)
          }
        } footer: {
          if hasFailed {
            Text("Your phone couldn’t store that. It may be out of space.")
          } else if let there {
            Text("“\(there.displayTitle)” is already in your Library.")
          }
        }
      }
      .navigationTitle("Add a link")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button(there == nil ? "Save" : "Open", action: finish).disabled(link == nil)
        }
      }
      .onAppear { isTyping = true }
    }
    .presentationDetents([.medium])
  }

  private func finish() {
    guard let link else { return }
    if let there {
      dismiss()
      open(there)
    } else if model.save(link) {
      dismiss()
    } else {
      hasFailed = true
    }
  }
}

/// A link copied as one, or as text.
private struct PastedLink: Transferable {
  let text: String

  static var transferRepresentation: some TransferRepresentation {
    ProxyRepresentation(importing: { (url: URL) in PastedLink(text: url.absoluteString) })
    ProxyRepresentation(importing: { (text: String) in PastedLink(text: text) })
  }
}
