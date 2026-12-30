import SwiftUI
import UIKit

/// What can be done with a highlight, beside it on the page.
struct HighlightControls: View {
  let reader: ReaderController
  let highlight: ReaderHighlight
  @State private var hasCopied = false
  @State private var isPublishing = false
  @Environment(PublicActs.self) private var acts

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let note = highlight.note {
        Button {
          reader.editing = highlight
        } label: {
          Text(note).font(.hand(.subheadline)).foregroundStyle(Color(.note)).lineLimit(3)
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 2)
            .contentShape(.rect)
        }
        .accessibilityHint("Edits the note")
      }
      if isPublic {
        Label("Public on Margin", systemImage: "globe").font(.footnote).foregroundStyle(.secondary)
          .padding(.horizontal, 16).padding(.top, highlight.note == nil ? 12 : 4)
      }
      HStack(spacing: 0) {
        switch reader.nextSize {
        case .sentence:
          button("Sentence", "arrow.up.left.and.arrow.down.right", id: "grow", grow)
        case .paragraph:
          button("Paragraph", "arrow.up.left.and.arrow.down.right", id: "grow", grow)
        case .word:
          button("Shrink", "arrow.down.right.and.arrow.up.left", id: "grow", grow)
        case nil: EmptyView()
        }
        button(hasCopied ? "Copied" : "Copy", hasCopied ? "checkmark" : "doc.on.doc", id: "copy") {
          copy()
        }
        button("Note", "square.and.pencil", id: "note") { reader.editing = highlight }
        share
        button("Remove", "trash", id: "remove") { reader.remove(highlight.id) }
          .foregroundStyle(.red)
      }
      .padding(.horizontal, 4)
    }
    .fixedSize(horizontal: false, vertical: true)
    .buttonStyle(.plain)
    // It has to fit beside the words, on the smallest phone.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .floats(in: .rect(cornerRadius: 22))
    .sensoryFeedback(.success, trigger: hasCopied) { $1 }
    .confirmationDialog(
      "Publish this highlight?", isPresented: $isPublishing, titleVisibility: .visible
    ) {
      Button("Publish on Margin") { reader.make([highlight.id], public: true, acts) }
    } message: {
      Text(
        "Anyone can see what you publish on Margin, with your notes. You can make it private again."
      )
    }
  }

  private var isPublic: Bool { reader.isPublic([highlight.id]) }

  /// What a page anyone can open can have done with it is as under the folded page.
  private var share: some View {
    Menu {
      if reader.save?.webURL != nil {
        Section("Anyone can see these") {
          Button("Post to Bluesky", systemImage: "bubble") {
            reader.composer = .bluesky([highlight.id])
          }
          if isPublic {
            Button("Make private on Margin", systemImage: "lock") {
              reader.make([highlight.id], public: false, acts)
            }
          } else {
            Button("Publish on Margin", systemImage: "globe") { isPublishing = true }
          }
        }
      }
      ShareLink(item: reader.quote([highlight.id])) {
        Label("Send to someone or an app", systemImage: "square.and.arrow.up")
      }
    } label: {
      icon("square.and.arrow.up")
    }
    .disabled(acts.isBusy)
    .accessibilityLabel("Share")
    .accessibilityIdentifier("highlight.share")
  }

  private func icon(_ name: String) -> some View {
    Image(systemName: name).font(.body.weight(.medium)).frame(width: 44, height: 44)
      .contentShape(.rect)
  }

  private func button(
    _ title: LocalizedStringKey, _ icon: String, id: String, _ action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      self.icon(icon)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("highlight." + id)
  }

  private func grow() { reader.send(.growHighlight) }

  private func copy() {
    UIPasteboard.general.string = highlight.words
    hasCopied = true
    let id = highlight.id
    Task {
      try? await Task.sleep(for: .seconds(0.7))
      if reader.tappedHighlight?.id == id { reader.send(.deselect) }
    }
  }
}
