import Observation
import UIKit
import WebKit

/// One text open in the reader page: sends it commands, and keeps what it reports.
@MainActor @Observable
final class ReaderController: NSObject {
  let text: ReaderText
  private(set) var reading: Reading
  var settings: ReaderSettings {
    didSet {
      guard settings != oldValue else { return }
      Library.settings = settings
      send(.settings(settings))
    }
  }

  private(set) var openedInMs: Int?
  private(set) var fraction = 0.0
  private(set) var page: Int?
  private(set) var pages: Int?
  private(set) var isSelecting = false
  private(set) var tappedHighlight: ReaderHighlight?
  /// The highlight whose note is being written.
  var editing: ReaderHighlight?
  var isSelectionTooLong = false

  @ObservationIgnored private(set) lazy var webView = makeWebView()

  init(text: ReaderText) {
    self.text = text
    reading = Library.reading(text.id)
    settings = Library.settings
  }

  private func makeWebView() -> ArticleWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController.add(MessageRelay(to: self), name: "reader")
    let webView = ArticleWebView(frame: .zero, configuration: configuration)
    webView.navigationDelegate = self
    webView.allowsLinkPreview = false
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.onHighlight = { [weak self] note in self?.send(.highlightSelection(note: note)) }
    #if DEBUG
      webView.isInspectable = true
    #endif
    webView.loadHTMLString(ReaderText.bundled("reader"), baseURL: nil)
    return webView
  }

  func send(_ command: ReaderCommand) {
    guard let json = try? JSONEncoder().encode(command) else { return }
    webView.callAsyncJavaScript(
      "skyreaderReceive(JSON.parse(command))",
      arguments: ["command": String(decoding: json, as: UTF8.self)],
      in: nil, in: .page)
  }

  func setNote(_ note: String, on id: String) {
    guard let index = reading.highlights.firstIndex(where: { $0.id == id }) else { return }
    reading.highlights[index].note = note.isEmpty ? nil : note
    if tappedHighlight?.id == id { tappedHighlight = reading.highlights[index] }
    save()
    send(.setNote(id: id, note: note))
  }

  func remove(_ id: String) {
    reading.highlights.removeAll { $0.id == id }
    if tappedHighlight?.id == id { tappedHighlight = nil }
    save()
    send(.removeHighlight(id: id))
  }

  private func save() { Library.save(reading, for: text.id) }

  fileprivate func receive(_ event: ReaderEvent) {
    switch event {
    case .ready:
      send(.open(html: ReaderText.bundled(text.id), lang: "en", reading: reading, settings: settings))
    case .opened(let ms):
      openedInMs = ms
    case .place(let place, let fraction, let page, let pages):
      self.fraction = fraction
      self.page = page
      self.pages = pages
      reading.place = place
      save()
    case .selection(let active):
      isSelecting = active
    case .highlightSaved(let highlight, let note):
      if let index = reading.highlights.firstIndex(where: { $0.id == highlight.id }) {
        reading.highlights[index] = highlight
        tappedHighlight = highlight
      } else {
        reading.highlights.append(highlight)
      }
      save()
      if note { editing = highlight }
    case .highlightRemoved(let id):
      reading.highlights.removeAll { $0.id == id }
      save()
    case .highlightTapped(let id):
      tappedHighlight = reading.highlights.first { $0.id == id }
    case .selectionTooLong:
      isSelectionTooLong = true
    case .linkTapped(let url):
      UIApplication.shared.open(url)
    }
  }
}

extension ReaderController: WKNavigationDelegate {
  // The page is loaded once and never goes anywhere.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
  ) async -> WKNavigationActionPolicy {
    action.navigationType == .other && action.request.url?.absoluteString == "about:blank"
      ? .allow : .cancel
  }

  // iOS ends a web view's process when memory runs short. The page says it's ready
  // again, and the text opens where it was.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    isSelecting = false
    tappedHighlight = nil
    webView.loadHTMLString(ReaderText.bundled("reader"), baseURL: nil)
  }
}

/// The web view holds on to its message handler, so it's given this rather than the
/// controller, which holds the web view.
private final class MessageRelay: NSObject, WKScriptMessageHandler {
  private weak var controller: ReaderController?

  init(to controller: ReaderController) { self.controller = controller }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard JSONSerialization.isValidJSONObject(message.body),
      let data = try? JSONSerialization.data(withJSONObject: message.body)
    else { return }
    do {
      controller?.receive(try JSONDecoder().decode(ReaderEvent.self, from: data))
    } catch {
      assertionFailure("Unreadable message from the reader page: \(error)")
    }
  }
}

/// A web view whose menu on selected text leads with Highlight and Note.
final class ArticleWebView: WKWebView {
  var onHighlight: ((_ note: Bool) -> Void)?

  override func buildMenu(with builder: any UIMenuBuilder) {
    super.buildMenu(with: builder)
    guard builder.system == .context else { return }
    let actions = [("Highlight", false), ("Note", true)].map { title, note in
      UIAction(title: title) { [weak self] _ in self?.onHighlight?(note) }
    }
    builder.insertSibling(
      UIMenu(title: "", options: .displayInline, children: actions), beforeMenu: .standardEdit)
  }
}
