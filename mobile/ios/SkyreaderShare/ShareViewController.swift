import SkyreaderKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What Safari, or any app with a link, opens from its share sheet.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private let sharing = Sharing()

  override func viewDidLoad() {
    super.viewDidLoad()
    let view = UIHostingController(
      rootView: ShareView(sharing: sharing) { [weak self] in
        self?.extensionContext?.completeRequest(returningItems: nil)
      })
    addChild(view)
    view.view.frame = self.view.bounds
    view.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    self.view.addSubview(view.view)
    view.didMove(toParent: self)

    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    Task { await sharing.save(items) }
  }
}

@MainActor
@Observable
final class Sharing {
  enum State: Equatable {
    case saving, saved, wasThere, kept
    case failed(String)
  }

  private(set) var state = State.saving
  private(set) var title = ""

  func save(_ items: [NSExtensionItem]) async {
    guard Shared.hasLaunched, let signIn = SavedSignIn.read() else {
      state = .failed("Open Skyreader and sign in first.")
      return
    }
    guard var page = await page(in: items, did: signIn.did) else {
      state = .failed("There’s no web page here to save.")
      return
    }
    title = page.article.title ?? page.url
    let outbox = Shared.outbox
    // Kept first, so closing this at any moment loses nothing.
    page.sending = .now
    let isKept = (try? outbox.add(page)) != nil
    let client = SkyreaderClient(baseURL: signIn.server.url, sessionID: signIn.sessionID)
    do {
      switch try await client.save(page) {
      case .saved: state = .saved
      case .wasThere: state = .wasThere
      case .refused(let reason): state = .failed(reason)
      }
      outbox.remove(page)
    } catch {
      page.sending = nil
      try? outbox.add(page)
      state = isKept ? .kept : .failed("Skyreader couldn’t save this page.")
    }
  }

  /// Safari gives the page as our script read it; other apps, a link.
  private func page(in items: [NSExtensionItem], did: String) async -> SharedPage? {
    let title = items.lazy.compactMap { $0.attributedContentText?.string }.first { !$0.isEmpty }
    let given = items.flatMap { $0.attachments ?? [] }
    for one in given where one.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
      let page: SharedPage? = await withCheckedContinuation { continuation in
        one.loadItem(forTypeIdentifier: UTType.propertyList.identifier) { @Sendable item, _ in
          let results = (item as? [String: Any])?[NSExtensionJavaScriptPreprocessingResultsKey]
          continuation.resume(
            returning: (results as? [String: Any]).flatMap { SharedPage(page: $0, did: did) })
        }
      }
      if let page { return page }
    }
    for one in given where one.canLoadObject(ofClass: URL.self) {
      let url: URL? = await withCheckedContinuation { continuation in
        _ = one.loadObject(ofClass: URL.self) { @Sendable url, _ in
          continuation.resume(returning: url)
        }
      }
      if let page = url.flatMap({ SharedPage($0.absoluteString, title: title, did: did) }) {
        return page
      }
    }
    return nil
  }
}

struct ShareView: View {
  var sharing: Sharing
  var close: () -> Void

  var body: some View {
    NavigationStack {
      VStack(spacing: 12) {
        switch sharing.state {
        case .saving: ProgressView()
        case .saved, .wasThere: Image(systemName: "checkmark.circle")
        case .kept: Image(systemName: "wifi.slash")
        case .failed: Image(systemName: "exclamationmark.triangle")
        }
        Text(message).font(.headline)
        if !sharing.title.isEmpty {
          Text(sharing.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }
      }
      .imageScale(.large)
      .multilineTextAlignment(.center)
      .padding()
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done", action: close) }
      }
    }
    .task(id: sharing.state) {
      AccessibilityNotification.Announcement(message).post()
      guard [.saved, .wasThere].contains(sharing.state) else { return }
      try? await Task.sleep(for: .seconds(1.2))
      if !Task.isCancelled { close() }
    }
  }

  private var message: String {
    switch sharing.state {
    case .saving: "Saving to Skyreader…"
    case .saved: "Saved to Skyreader"
    case .wasThere: "You’ve already saved this"
    case .kept: "Kept on this phone. It’s saved the next time you open Skyreader."
    case .failed(let reason): reason
    }
  }
}
