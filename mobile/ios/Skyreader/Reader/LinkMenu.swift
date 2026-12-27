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

/// What the web app's menu on a link offers most: open it, save it, or copy it.
struct LinkMenu: View {
  let link: TappedLink
  let library: LibraryModel
  /// The save it's in.
  let source: Save?
  /// Or the post, which isn't on the Desk either.
  var post: SitePost?
  /// To be done once the menu has gone.
  let then: (@escaping () -> Void) -> Void
  let openPage: (URL) -> Void
  /// To read now, beside the save it's in.
  let openSave: (String) -> Void
  /// Once it's on the Desk.
  let sentToDesk: () -> Void
  @State private var done: Done?
  @State private var isShown = true
  @Environment(\.dismiss) private var dismiss

  private enum Done { case copied, saved, failed, saving, away, onDesk, deskFull }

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
      switch done {
      case .saving: row("Saving…", "hourglass") {}
      case .away: row("Saved, for when you’re online", "wifi.slash") {}
      case .onDesk: row("On your Desk", "checkmark") {}
      case .deskFull: row("\(DeskAround.full)", "exclamationmark.triangle") {}
      case .saved: row("Saving to your Queue", "checkmark") {}
      case .failed: row("Couldn’t save it", "exclamationmark.triangle") {}
      default:
        if let post {
          if save == nil {
            row("Save to Skyreader", "bookmark") {
              finish(library.save(link.address, called: link.text, from: post) ? .saved : .failed)
            }
          }
        } else if let save, save.rkey != source?.rkey {
          row("Open in Skyreader", "book") { read(save) }
          if !library.desk.pieces.contains(save.rkey) {
            row("Add to Desk", "rectangle.stack.badge.plus") { sendToDesk(save) }
          }
        } else if save == nil, let source {
          row("Save and open", "book") { saveAndOpen(from: source) }
          if !library.desk.awaited.contains(link.address) {
            row("Add to Desk", "rectangle.stack.badge.plus") { sendToDesk(nil) }
          }
          row("Save to Skyreader", "bookmark") {
            finish(library.save(link.address, called: link.text, from: source) ? .saved : .failed)
          }
        }
      }
      row(done == .copied ? "Copied" : "Copy link", done == .copied ? "checkmark" : "doc.on.doc") {
        UIPasteboard.general.url = link.url
        finish(.copied)
      }
      row("Open link", "safari") {
        then { openPage(link.url) }
        dismiss()
      }
    }
    .padding(.vertical, 4)
    .frame(width: 270)
    .buttonStyle(.plain)
    .onDisappear { isShown = false }
    .sensoryFeedback(.success, trigger: done) { [.copied, .saved, .onDesk].contains($1) }
  }

  private func read(_ save: Save) {
    then { openSave(save.rkey) }
    dismiss()
  }

  /// The server reads the page first, which takes a moment.
  private func saveAndOpen(from source: Save) {
    guard library.save(link.address, called: link.text, from: source) else {
      return finish(.failed)
    }
    done = .saving
    Task {
      await library.sync()
      // Put away meanwhile, it's only saved.
      guard isShown else { return }
      if let save = library.save(of: link.address) {
        read(save)
      } else {
        finish(library.isWaiting(link.address) ? .away : .failed)
      }
    }
  }

  private func sendToDesk(_ save: Save?) {
    guard let source else { return }
    let after = library.desk.pieces.contains(source.rkey) ? source.rkey : nil
    let hasRoom =
      if let save {
        library.changeDesk { $0.put(save.rkey, after: after) }
      } else {
        !library.desk.isFull
          && library.putOnDesk(link.address, called: link.text, from: source)
      }
    guard hasRoom else { return finish(library.desk.isFull ? .deskFull : .failed) }
    then(sentToDesk)
    finish(.onDesk)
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
      try? await Task.sleep(for: .seconds([.away, .deskFull].contains(result) ? 2.5 : 0.9))
      dismiss()
    }
  }
}
