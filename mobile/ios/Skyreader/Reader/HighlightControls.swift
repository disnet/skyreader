import SwiftUI
import UIKit

/// What can be done with a highlight, beside it on the page.
struct HighlightControls: View {
  let reader: ReaderController
  let highlight: ReaderHighlight
  @State private var hasCopied = false

  var body: some View {
    VStack(spacing: 0) {
      if let note = highlight.note {
        Button {
          reader.editing = highlight
        } label: {
          Text(note).font(.subheadline).lineLimit(3).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 6)
            .contentShape(.rect)
        }
        .accessibilityHint("Edits the note")
      }
      HStack(spacing: 0) {
        switch reader.nextSize {
        case .sentence: button("Sentence", "text.alignleft", id: "grow", grow)
        case .paragraph: button("Paragraph", "text.justifyleft", id: "grow", grow)
        case .word:
          button("Shrink", "arrow.down.right.and.arrow.up.left", id: "grow", grow)
        case nil: EmptyView()
        }
        button(hasCopied ? "Copied" : "Copy", hasCopied ? "checkmark" : "doc.on.doc", id: "copy") {
          copy()
        }
        button("Note", "square.and.pencil", id: "note") { reader.editing = highlight }
        button("Remove", "trash", id: "remove") { reader.remove(highlight.id) }
          .foregroundStyle(.red)
      }
      .padding(.horizontal, 4)
    }
    .fixedSize(horizontal: highlight.note == nil, vertical: true)
    .frame(maxWidth: 320)
    .buttonStyle(.plain)
    // It has to fit beside the words, on the smallest phone.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .floats(in: .rect(cornerRadius: 22))
    .sensoryFeedback(.success, trigger: hasCopied) { $1 }
  }

  private func button(
    _ title: LocalizedStringKey, _ icon: String, id: String, _ action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      VStack(spacing: 4) {
        Image(systemName: icon).font(.body.weight(.medium)).frame(height: 22)
        Text(title).font(.caption2.weight(.medium)).lineLimit(1)
      }
      .fixedSize()
      .padding(.horizontal, 8).frame(minWidth: 62, minHeight: 54)
      .frame(maxWidth: .infinity)
      .contentShape(.rect)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("highlight." + id)
  }

  private func grow() { reader.send(.growHighlight) }

  private func copy() {
    UIPasteboard.general.string =
      highlight.passage
      ?? highlight.selector.exact.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    hasCopied = true
    let id = highlight.id
    Task {
      try? await Task.sleep(for: .seconds(0.7))
      if reader.tappedHighlight?.id == id { reader.send(.deselect) }
    }
  }
}
