import SwiftUI
import UIKit
import WebKit

/// A YouTube video from the text, in a page of its own (mobile/player): the text's loads
/// nothing but pictures.
@MainActor
final class VideoPlayer: NSObject {
  let id: String
  let webView: WKWebView
  /// Where it is, in seconds, about once in each. Nil once it's over.
  private let onTime: (Int?) -> Void
  private let onGone: () -> Void

  /// YouTube plays nothing for an app that doesn't say which it is: a web address made of its
  /// identifier (developers.google.com/youtube/terms/required-minimum-functionality).
  private static let address = URL(string: "https://app.skyreader.ios/")!

  private static let page: String = {
    guard
      let url = Bundle.main.url(
        forResource: "player", withExtension: "html", subdirectory: "reader"),
      let html = try? String(contentsOf: url, encoding: .utf8)
    else { fatalError("reader/player.html is missing: run `npm run build` in mobile/") }
    return html
  }()

  init(
    id: String, start: Int, onTime: @escaping (Int?) -> Void, onGone: @escaping () -> Void
  ) {
    self.id = id
    self.onTime = onTime
    self.onGone = onGone
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.preferences.isElementFullscreenEnabled = true
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    webView.configuration.userContentController.add(TimeRelay(to: self), name: "player")
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = .black
    webView.scrollView.isScrollEnabled = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    #if DEBUG
      webView.isInspectable = true
    #endif
    let query = [URLQueryItem(name: "v", value: id), URLQueryItem(name: "start", value: "\(start)")]
    webView.loadHTMLString(Self.page, baseURL: Self.address.appending(queryItems: query))
  }

  func play(from seconds: Int) {
    webView.callAsyncJavaScript(
      "skyreaderSeek(seconds)", arguments: ["seconds": seconds], in: nil, in: .page)
  }

  func pause() {
    webView.callAsyncJavaScript("skyreaderPause()", arguments: [:], in: nil, in: .page)
  }

  fileprivate func isAt(_ seconds: Int?) { onTime(seconds) }

  private func openOutside(_ url: URL?) {
    guard let url, ["http", "https"].contains(url.scheme) else { return }
    UIApplication.shared.open(url)
  }
}

extension VideoPlayer: WKNavigationDelegate, WKUIDelegate {
  /// Only the player moves about in the page. What leads out of it, such as "Watch on YouTube",
  /// opens there.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
  ) async -> WKNavigationActionPolicy {
    guard action.targetFrame?.isMainFrame == true,
      action.request.url?.host() != Self.address.host()
    else { return .allow }
    openOutside(action.request.url)
    return .cancel
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    openOutside(action.request.url)
    return nil
  }

  /// Loaded again it would play, and it may have been paused.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onGone() }
}

/// The web view holds on to its message handler, and the player to the web view.
private final class TimeRelay: NSObject, WKScriptMessageHandler {
  private weak var player: VideoPlayer?

  init(to player: VideoPlayer) { self.player = player }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard let at = message.body as? [String: Any] else { return }
    player?.isAt((at["seconds"] as? NSNumber)?.intValue)
  }
}

private struct PlayerView: UIViewRepresentable {
  let player: VideoPlayer
  func makeUIView(context: Context) -> WKWebView { player.webView }
  func updateUIView(_ view: WKWebView, context: Context) {}
}

/// What the text brings that's shown over the page: its video, above the text, and a picture
/// that was tapped, over everything.
struct MediaOverPage: ViewModifier {
  @Bindable var reader: ReaderController
  let layout: PageLayout
  let isOut: Bool
  /// The bar is over the top of the page. Nothing may be over the player.
  let showsNavigation: Bool
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  func body(content: Content) -> some View {
    content
      .overlay(alignment: .top) {
        if let video = reader.video {
          PlayerView(player: video)
            .id(ObjectIdentifier(video))
            .frame(height: layout.videoHeight)
            // Not up behind the clock.
            .background(.black, ignoresSafeAreaEdges: [])
            .accessibilityIdentifier("player")
            // Clear of the ring around a lifted page, too.
            .padding(.horizontal, max(layout.origin.x, layout.lifted(by: 1).leading))
            .padding(
              .top, layout.origin.y + layout.top + (showsNavigation ? layout.navigation : 0)
            )
            // Nor does the text show above it.
            .background(Color(.page))
            .animation(reducesMotion ? nil : .easeOut(duration: 0.2), value: showsNavigation)
            .transition(.opacity)
        }
      }
      // Too small to be watched, or covered.
      .onChange(of: isOut || reader.folded.isOpen || reader.enlarged != nil) {
        if $1 { reader.video?.pause() }
      }
      .fullScreenCover(item: $reader.enlarged) { picture in
        PictureViewer(picture: picture) { reader.closePicture() }
          .presentationBackground(.clear)
      }
  }
}

/// For the bar over the page.
struct CloseVideo: ToolbarContent {
  let reader: ReaderController

  var body: some ToolbarContent {
    if reader.video != nil {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Close video") { reader.closeVideo() }
      }
    }
  }
}
