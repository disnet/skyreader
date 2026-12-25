import SkyreaderKit
import SwiftUI
import UIKit

/// A link in the text that was tapped, and where it is on the page.
struct TappedLink: Identifiable, Equatable {
  let id = UUID()
  /// As it's in the text.
  let address: String
  let url: URL
  let text: String
  let box: CGRect
}

/// What the web app's menu on a link offers most: open it, copy it, or save it.
struct LinkMenu: View {
  let link: TappedLink
  let library: LibraryModel
  /// The save it's in.
  let source: Save?
  /// To be done once the menu has gone.
  let then: (@escaping () -> Void) -> Void
  let openPage: (URL) -> Void
  let openSave: (String) -> Void
  @State private var done: Done?
  @Environment(\.dismiss) private var dismiss

  private enum Done { case copied, saved, failed }

  var body: some View {
    let save = library.save(of: link.address)
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 2) {
        Text(link.url.host()?.replacing(/^www\./, with: "") ?? link.url.absoluteString)
          .font(.subheadline.weight(.semibold)).lineLimit(1)
        if !link.text.isEmpty {
          Text(link.text).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
        }
      }
      .padding(.horizontal, 16).padding(.vertical, 12)
      .accessibilityElement(children: .combine)
      Divider()
      row("Open link", "safari") {
        then { openPage(link.url) }
        dismiss()
      }
      row(done == .copied ? "Copied" : "Copy link", done == .copied ? "checkmark" : "doc.on.doc") {
        UIPasteboard.general.url = link.url
        finish(.copied)
      }
      if let save, save.rkey != source?.rkey {
        row("Open in Skyreader", "book") {
          then { openSave(save.rkey) }
          dismiss()
        }
      } else if save == nil, let source {
        switch done {
        case .saved: row("Saving to your Queue", "checkmark") {}
        case .failed: row("Couldn’t save it", "exclamationmark.triangle") {}
        default:
          row("Save to Skyreader", "bookmark") {
            finish(library.save(link.address, called: link.text, from: source) ? .saved : .failed)
          }
        }
      }
    }
    .padding(.vertical, 4)
    .frame(width: 270)
    .buttonStyle(.plain)
    .sensoryFeedback(.success, trigger: done) { $1 == .copied || $1 == .saved }
  }

  private func row(
    _ title: LocalizedStringKey, _ icon: String, _ action: @escaping () -> Void
  ) -> some View {
    Button {
      // It's closing already.
      if done == nil { action() }
    } label: {
      Label(title, systemImage: icon)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(.horizontal, 16).contentShape(.rect)
    }
  }

  private func finish(_ result: Done) {
    done = result
    Task {
      try? await Task.sleep(for: .seconds(0.9))
      dismiss()
    }
  }
}
