import SkyreaderKit
import SwiftUI
import UIKit

/// Where a page can be sent, on the ground: to someone, and under that where anyone can see it.
struct SharePanel: View {
  let reader: ReaderController
  let save: Save
  let library: LibraryModel
  @State private var hasCopied = false
  @State private var isRemoving = false
  @Environment(PublicActs.self) private var acts

  private var sharing: PublicSharing { library.sharing }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let url = save.webURL {
        ShareLink(item: url) {
          GroundRowLabel(
            title: "Send to someone or an app", icon: "square.and.arrow.up", trailing: EmptyView())
        }
        GroundRow(
          hasCopied ? "Link copied" : "Copy link", icon: hasCopied ? "checkmark" : "link"
        ) {
          UIPasteboard.general.string = save.url
          hasCopied = true
        }
      }
      Text("Public: anyone can see these").font(.footnote.weight(.semibold))
        .foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
        .padding(.top, 24).padding(.bottom, 8)
      recommend
      linkblog
      GroundRow("Post to Bluesky", icon: "bubble") { reader.composer = .bluesky([]) }
    }
    .disabled(acts.isBusy)
    .sensoryFeedback(.success, trigger: hasCopied) { $1 }
    .task(id: save.url) { await library.loadPublicSharing() }
    .task(id: hasCopied) {
      guard hasCopied else { return }
      try? await Task.sleep(for: .seconds(1.6))
      hasCopied = false
    }
  }

  private var recommend: some View {
    let isOn = sharing.isRecommended(save.url)
    return GroundRow("Recommend", icon: "hand.thumbsup") {
      acts.perform(.recommend) { try await library.recommend(save, !isOn) }
    } trailing: {
      // Its look only: the whole row is the switch.
      Toggle("", isOn: .constant(isOn)).labelsHidden().tint(.accentColor)
        .allowsHitTesting(false).accessibilityHidden(true)
    }
    .accessibilityAddTraits(.isToggle)
    .accessibilityValue(isOn ? "On" : "Off")
  }

  @ViewBuilder private var linkblog: some View {
    if sharing.isOnLinkblog(save.url) {
      GroundRow("Remove from your linkblog", icon: "text.badge.minus", detail: "It’s there now") {
        isRemoving = true
      }
      .confirmationDialog(
        "Remove it from your linkblog?", isPresented: $isRemoving, titleVisibility: .visible
      ) {
        Button("Remove", role: .destructive) {
          acts.perform(.linkblog) { try await library.takeOffLinkblog(save) }
        }
      } message: {
        Text("What you wrote with it goes too.")
      }
    } else {
      let isDeleted = sharing.linkblog?.disabled == true
      GroundRow(
        "Share to your linkblog", icon: "text.badge.plus",
        detail: isDeleted ? "You deleted it. Bring it back on skyreader.app" : nil
      ) { reader.composer = .linkblog }
      .disabled(isDeleted)
    }
  }
}
