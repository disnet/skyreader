import Observation
import SkyreaderKit
import UIKit
import WebKit

/// One save open in the reader page: sends it commands, and hands what it reports to the
/// library.
@MainActor @Observable
final class ReaderController: NSObject {
  enum Text { case loading, ready, none, unreachable }

  let rkey: String
  private(set) var text = Text.loading
  var settings: ReaderSettings {
    didSet {
      guard settings != oldValue else { return }
      settings.save()
      send(.settings(settings))
    }
  }

  private(set) var fraction = 0.0
  private(set) var page: Int?
  private(set) var pages: Int?
  private(set) var isSelecting = false
  private(set) var tappedID: String?
  /// Where the reading before this one stopped, until the reader moves.
  private(set) var earlierPlace: Place?
  /// The highlight whose note is being written.
  var editing: ReaderHighlight?
  var isSelectionTooLong = false
  /// A page a link in the text goes to.
  var link: WebPage?

  @ObservationIgnored private(set) lazy var webView = makeWebView()
  @ObservationIgnored private let library: LibraryModel
  @ObservationIgnored private var html = ""
  @ObservationIgnored private var isPageReady = false
  @ObservationIgnored private var place: Place?
  /// The place the page opened at: being there isn't reading.
  @ObservationIgnored private var openedAt: Place?
  @ObservationIgnored private var hasMoved = false
  @ObservationIgnored private var keeping: Task<Void, Never>?

  init(rkey: String, library: LibraryModel) {
    self.rkey = rkey
    self.library = library
    settings = .saved
  }

  var save: Save? { library.library.saves[rkey] }

  var highlights: [ReaderHighlight] {
    (save?.highlights ?? []).compactMap(ReaderHighlight.init)
  }

  var tappedHighlight: ReaderHighlight? {
    tappedID.flatMap { id in highlights.first { $0.id == id } }
  }

  // MARK: Opening

  /// Again after `unreachable`, too.
  func load() async {
    guard text != .ready, let save else { return }
    text = .loading
    switch await library.text(of: save) {
    case .html(let html):
      self.html = html
      place = library.place(in: rkey)
      if library.isNewReading(rkey) { readAgain() }
      text = .ready
      open()
    case .none: text = .none
    case .unreachable: text = .unreachable
    }
  }

  /// Read again after a long time: from the top, as on the web.
  private func readAgain() {
    let openedAt = Date()
    if let place, place.paragraph > 0 {
      earlierPlace = place
      self.place = nil
    }
    // Another device may have been in it since the phone last heard.
    Task { [library, rkey, weak self] in
      await library.sync()
      if library.beginReading(rkey, at: openedAt) { return }
      guard let self, earlierPlace != nil else { return }
      earlierPlace = library.place(in: rkey)
      goToEarlierPlace()
    }
  }

  /// Draws it again as the library has it, after a change was refused.
  func redraw() { open() }

  private func open() {
    guard isPageReady, text == .ready, let save else { return }
    openedAt = nil
    send(
      .open(
        ReaderArticle(
          html: html, url: save.kind == .book ? "" : save.url,
          pictures: "\(PictureHandler.scheme)://save/\(rkey)", title: save.displayTitle,
          byline: save.byline, highlights: highlights, place: place),
        settings: settings))
  }

  func goToEarlierPlace() {
    guard let earlierPlace else { return }
    place = earlierPlace
    self.earlierPlace = nil
    hasMoved = true
    open()
  }

  /// The reader is leaving the text, or the app.
  func rest() {
    keeping?.cancel()
    keeping = nil
    guard hasMoved, let place else { return }
    library.share(place, isAtEnd: fraction >= 1, in: rkey)
    // Said once: by the time they're back, they may have read on elsewhere.
    openedAt = place
    hasMoved = false
  }

  private func makeWebView() -> ArticleWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController.add(MessageRelay(to: self), name: "reader")
    configuration.setURLSchemeHandler(
      PictureHandler(rkey: rkey, library: library), forURLScheme: PictureHandler.scheme)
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
    webView.loadHTMLString(Self.readerPage, baseURL: nil)
    return webView
  }

  /// mobile/reader, as `npm run build` made it.
  private static let readerPage: String = {
    guard
      let url = Bundle.main.url(
        forResource: "reader", withExtension: "html", subdirectory: "reader"),
      let html = try? String(contentsOf: url, encoding: .utf8)
    else { fatalError("reader/reader.html is missing: run `npm run build` in mobile/") }
    return html
  }()

  func send(_ command: ReaderCommand) {
    guard let json = try? JSONEncoder().encode(command) else { return }
    webView.callAsyncJavaScript(
      "skyreaderReceive(JSON.parse(command))",
      arguments: ["command": String(decoding: json, as: UTF8.self)],
      in: nil, in: .page)
  }

  // MARK: Highlights

  func setNote(_ note: String, on id: String) {
    guard var highlight = highlights.first(where: { $0.id == id }),
      highlight.note ?? "" != note
    else { return }
    highlight.note = note.isEmpty ? nil : note
    library.perform(
      .highlight(save: rkey, id: id, highlight.json, fields: ["note"]))
    send(.setNote(id: id, note: note))
  }

  func remove(_ id: String) {
    library.perform(.highlight(save: rkey, id: id, nil, fields: nil))
    if tappedID == id { tappedID = nil }
    send(.removeHighlight(id: id))
  }

  private func keep(_ highlight: ReaderHighlight) {
    if highlights.contains(where: { $0.id == highlight.id }) {
      library.perform(
        .highlight(
          save: rkey, id: highlight.id, highlight.json, fields: ["selector", "passage"]))
    } else if let save {
      library.perform(
        .highlight(save: rkey, id: highlight.id, highlight.json(from: save), fields: nil))
    }
  }

  // MARK: What the page reports

  fileprivate func receive(_ event: ReaderEvent) {
    switch event {
    case .ready:
      isPageReady = true
      open()
    case .opened:
      break
    case .place(let place, let fraction, let page, let pages):
      self.fraction = fraction
      self.page = page
      self.pages = pages
      moved(to: place)
    case .selection(let active):
      isSelecting = active
    case .highlightSaved(let highlight, let note):
      keep(highlight)
      if note { editing = highlight }
    case .highlightRemoved(let id):
      library.perform(.highlight(save: rkey, id: id, nil, fields: nil))
    case .highlightTapped(let id):
      tappedID = id
    case .selectionTooLong:
      isSelectionTooLong = true
    case .linkTapped(let url):
      if url.scheme == "mailto" {
        UIApplication.shared.open(url)
      } else {
        link = WebPage(url: url)
      }
    }
  }

  private func moved(to place: Place) {
    self.place = place
    guard let openedAt else {
      openedAt = place
      return
    }
    if !hasMoved, place == openedAt { return }
    hasMoved = true
    earlierPlace = nil
    // Kept soon, not each time: scrolling reports several a second.
    keeping =
      keeping
      ?? Task { [weak self] in
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled, let self else { return }
        keeping = nil
        if let place = self.place { library.keep(place, in: rkey) }
      }
  }
}

extension ReaderSettings {
  /// The same for every text, on this phone.
  static var saved: ReaderSettings {
    UserDefaults.standard.data(forKey: "reader")
      .flatMap { try? JSONDecoder().decode(ReaderSettings.self, from: $0) } ?? ReaderSettings()
  }

  func save() {
    UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: "reader")
  }
}

extension ReaderHighlight {
  /// Nil for one with no quote to find.
  init?(_ json: JSONValue) {
    guard let data = try? JSONEncoder().encode(json),
      let highlight = try? JSONDecoder().decode(ReaderHighlight.self, from: data)
    else { return nil }
    self = highlight
  }

  var json: JSONValue {
    guard let data = try? JSONEncoder().encode(self),
      let json = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return .null }
    return json
  }

  /// A new one says where it's from, as the web app's do (`useHighlights`).
  func json(from save: Save) -> JSONValue {
    guard case .object(var highlight) = json else { return .null }
    if save.webURL != nil { highlight["sourceUrl"] = .string(save.url) }
    if let title = save.title, !title.isEmpty { highlight["sourceTitle"] = .string(title) }
    return .object(highlight)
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
    isPageReady = false
    isSelecting = false
    tappedID = nil
    webView.loadHTMLString(Self.readerPage, baseURL: nil)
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
