import SafariServices
import SkyreaderKit
import SwiftUI

/// A page on the web, shown over the app.
struct WebPage: Identifiable {
  let url: URL
  var id: URL { url }
}

struct SafariView: UIViewControllerRepresentable {
  let url: URL

  func makeUIViewController(context: Context) -> SFSafariViewController {
    SFSafariViewController(url: url)
  }

  func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

extension Save {
  /// Its page, if it has one: an uploaded file doesn't.
  var webURL: URL? {
    URL(string: url).flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil }
  }
}
