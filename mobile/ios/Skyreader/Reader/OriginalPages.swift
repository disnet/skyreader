import PDFKit
import SkyreaderKit
import SwiftUI

/// A saved PDF as it was printed, over its text: for its figures, tables and equations. What's
/// highlighted in the text is marked here too.
struct OriginalPages: View {
  let save: Save
  let library: LibraryModel
  @State private var pages = PagesController()
  @State private var failure: Failure?
  @State private var attempt = 0
  @State private var isShowingContents = false
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  private enum Failure { case missing, unreachable, unreadable }

  var body: some View {
    NavigationStack {
      content
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.ground))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
          if pages.count > 0 {
            ToolbarItem(placement: .principal) {
              Text("\(pages.page) of \(pages.count)").font(.subheadline).monospacedDigit()
                .accessibilityLabel("Page \(pages.page) of \(pages.count)")
                .accessibilityIdentifier("original-page")
            }
          }
          ToolbarItemGroup(placement: .primaryAction) {
            if pages.canGoBack {
              Button("Back to where you were", systemImage: "arrow.uturn.backward") {
                pages.goBack()
              }
            }
            if !pages.contents.isEmpty {
              Button("Contents", systemImage: "list.bullet") { isShowingContents = true }
            }
          }
        }
    }
    .task(id: attempt) { await load() }
    .onDisappear(perform: keepPlace)
    // Read on elsewhere, and only heard of now.
    .onChange(of: save.printedPlace) { pages.follow(save.printedPlace) }
    .onChange(of: scenePhase) { if scenePhase == .background { keepPlace() } }
    .sheet(isPresented: $isShowingContents) {
      PagesContents(entries: pages.contents) { pages.go(to: $0) }
    }
    .sheet(item: $pages.webPage) { SafariView(url: $0.url).ignoresSafeArea() }
  }

  @ViewBuilder private var content: some View {
    if let failure {
      ContentUnavailableView {
        switch failure {
        case .missing: Label("No pages here", systemImage: "doc")
        case .unreachable: Label("Not on this phone", systemImage: "wifi.slash")
        case .unreadable: Label("Can’t show this PDF", systemImage: "doc")
        }
      } description: {
        switch failure {
        case .missing: Text("Skyreader couldn’t get the original of this PDF.")
        case .unreachable: Text("The pages arrive when you’re back online.")
        case .unreadable: Text("The file may be damaged.")
        }
      } actions: {
        if failure != .unreadable { Button("Try again") { attempt += 1 } }
        if failure != .unreachable, let url = save.webURL {
          Button("Open web page", systemImage: "safari") { pages.webPage = WebPage(url: url) }
        }
      }
    } else if pages.count > 0 {
      PagesOnScreen(pages: pages).ignoresSafeArea(edges: .bottom)
    } else {
      ProgressView()
    }
  }

  private func load() async {
    guard pages.count == 0 else { return }
    failure = nil
    switch await library.original(of: save) {
    case .missing: failure = .missing
    case .unreachable: failure = .unreachable
    case .pdf(let data):
      guard pages.open(data, at: save.printedPlace) else { return failure = .unreadable }
      await pages.mark(save.highlights.compactMap(ReaderHighlight.init), in: data)
    }
  }

  private func keepPlace() {
    if let place = pages.takeNewPlace() { library.share(place, in: save.rkey) }
  }
}

/// A PDF's own table of contents.
private struct PagesContents: View {
  let entries: [PagesController.Entry]
  let choose: (PagesController.Entry) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List(entries) { entry in
        Button {
          choose(entry)
          dismiss()
        } label: {
          HStack(alignment: .firstTextBaseline) {
            Text(entry.title)
            Spacer()
            Text(entry.page, format: .number).foregroundStyle(.secondary).monospacedDigit()
              .accessibilityLabel("Page \(entry.page)")
          }
          .padding(.leading, 16 * Double(min(entry.depth, 4)))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
      }
      .listStyle(.plain)
      .navigationTitle("Contents")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
  }
}

private struct PagesOnScreen: UIViewRepresentable {
  let pages: PagesController
  func makeUIView(context: Context) -> PagesView { pages.view }
  func updateUIView(_ view: PagesView, context: Context) {}
}

@MainActor @Observable
final class PagesController: NSObject {
  struct Entry: Identifiable {
    let id: Int
    let title: String
    let depth: Int
    let page: Int
    let destination: PDFDestination
  }

  private(set) var page = 1
  /// None until it's open.
  private(set) var count = 0
  private(set) var contents: [Entry] = []
  /// Where the reader was each time they followed a link in it, or its contents. PDFKit's own
  /// history comes back to other pages.
  private var earlierPlaces: [PrintedPlace] = []
  var canGoBack: Bool { !earlierPlaces.isEmpty }
  /// Where a link in it leads.
  var webPage: WebPage?
  @ObservationIgnored private(set) lazy var view = makeView()

  /// False if it isn't a PDF that can be read.
  func open(_ data: Data, at place: PrintedPlace?) -> Bool {
    guard let document = PDFDocument(data: data), document.pageCount > 0 else { return false }
    page = min(place?.page ?? 1, document.pageCount)
    contents = Self.contents(of: document)
    view.opensAt = place
    view.document = document
    count = document.pageCount
    return true
  }

  /// Reading every page's words can take a while, so they're marked once that's done.
  func mark(_ highlights: [ReaderHighlight], in data: Data) async {
    guard !highlights.isEmpty else { return }
    let found = await Task.detached(priority: .userInitiated) {
      // A document of its own: the one on the screen is being drawn.
      let document = PDFDocument(data: data)
      let text = PrintedText(
        pages: (0..<(document?.pageCount ?? 0)).map { document?.page(at: $0)?.string ?? "" })
      return highlights.flatMap {
        text.find($0.selector.exact, prefix: $0.selector.prefix, suffix: $0.selector.suffix)
      }
    }.value
    for part in found {
      guard let page = view.document?.page(at: part.page) else { continue }
      // A link takes a tap only from on top of the marks.
      let links = page.annotations.filter { $0.type == "Link" }
      defer {
        for link in links {
          page.removeAnnotation(link)
          page.addAnnotation(link)
        }
      }
      for line in page.selection(for: part.range)?.selectionsByLine() ?? [] {
        let mark = PDFAnnotation(
          bounds: line.bounds(for: page), forType: .highlight, withProperties: nil)
        // As on the page of its text (`--gold` in reader.css), but paper is always light.
        mark.color = UIColor(red: 245 / 255, green: 197 / 255, blue: 24 / 255, alpha: 0.42)
        page.addAnnotation(mark)
      }
    }
  }

  func go(to entry: Entry) {
    view.placeBefore = view.place
    view.go(to: entry.destination)
  }

  func goBack() {
    if let place = earlierPlaces.popLast() { view.show(place) }
  }

  /// Where the reader has come to, if it isn't known yet: only looking isn't reading.
  func takeNewPlace() -> PrintedPlace? {
    guard let place = view.place else { return nil }
    // VoiceOver scrolls without a finger's pan.
    let turned = UIAccessibility.isVoiceOverRunning && place.page != view.opensAt?.page ?? 1
    guard view.hasMoved || turned else { return nil }
    view.hasMoved = false
    view.opensAt = place
    return place
  }

  /// Until the reader has moved.
  func follow(_ place: PrintedPlace?) {
    guard let place, !view.hasMoved, place != view.opensAt else { return }
    view.opensAt = place
    if view.hasOpened { view.show(place) }
  }

  private func makeView() -> PagesView {
    let view = PagesView()
    view.backgroundColor = .ground
    view.delegate = self
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(turned), name: .PDFViewPageChanged, object: view)
    center.addObserver(
      self, selector: #selector(jumped), name: .PDFViewChangedHistory, object: view)
    return view
  }

  @objc private func turned() {
    guard view.hasOpened, let current = view.currentPage, let document = view.document else {
      return
    }
    page = document.index(for: current) + 1
  }

  @objc private func jumped() {
    guard view.hasOpened, let place = view.placeBefore else { return }
    // One jump may be told of more than once.
    view.placeBefore = nil
    earlierPlaces.append(place)
    view.hasMoved = true
  }

  private static func contents(of document: PDFDocument) -> [Entry] {
    var entries: [Entry] = []
    func add(_ outline: PDFOutline, _ depth: Int) {
      for index in 0..<outline.numberOfChildren where entries.count < 1000 {
        guard let child = outline.child(at: index) else { continue }
        let title = child.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let destination = child.destination ?? (child.action as? PDFActionGoTo)?.destination
        if !title.isEmpty, let destination, let page = destination.page {
          entries.append(
            Entry(
              id: entries.count, title: title, depth: depth, page: document.index(for: page) + 1,
              destination: destination))
        }
        // A damaged file's could go round in a circle.
        if depth < 8 { add(child, depth + 1) }
      }
    }
    if let root = document.outlineRoot { add(root, 0) }
    return entries
  }
}

extension PagesController: PDFViewDelegate {
  /// Links within it are followed by the view itself.
  nonisolated func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    MainActor.assumeIsolated {
      switch url.scheme?.lowercased() {
      case "http", "https": webPage = WebPage(url: url)
      case "mailto": UIApplication.shared.open(url)
      default: break
      }
    }
  }
}

/// Every page, one under another, as wide as the screen until it's pinched.
final class PagesView: PDFView {
  var opensAt: PrintedPlace?
  private(set) var hasOpened = false
  /// By hand, since the place was last kept.
  var hasMoved = false
  /// Where it was as the finger landed, which may be on a link.
  var placeBefore: PrintedPlace?

  override init(frame: CGRect) {
    super.init(frame: frame)
    displayMode = .singlePageContinuous
    displayDirection = .vertical
    autoScales = true
  }

  required init?(coder: NSCoder) { fatalError("Not used") }

  private var scroll: UIScrollView? {
    subviews.lazy.compactMap { $0 as? UIScrollView }.first
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let fit = scaleFactorForSizeToFit
    guard document != nil, bounds.width > 0, fit > 0 else { return }
    if abs(fit - minScaleFactor) > 0.001 {
      let fits = autoScales
      minScaleFactor = fit
      maxScaleFactor = max(6 * fit, 4)
      // Setting the limits can turn it off.
      if fits { autoScales = true }
    }
    guard !hasOpened else { return }
    hasOpened = true
    scroll?.panGestureRecognizer.addTarget(self, action: #selector(moved))
    scroll?.pinchGestureRecognizer?.addTarget(self, action: #selector(moved))
    if let opensAt { show(opensAt) }
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if event?.type == .touches { placeBefore = place }
    return super.hitTest(point, with: event)
  }

  @objc private func moved() { hasMoved = true }

  var place: PrintedPlace? {
    let middle = CGPoint(x: bounds.midX, y: bounds.midY)
    guard let document else { return nil }
    // The middle never gets to the end of the last page, and then it would never be finished.
    if let last = document.page(at: document.pageCount - 1),
      convert(last.bounds(for: displayBox), from: last).maxY <= bounds.maxY + 1
    {
      return PrintedPlace(page: document.pageCount, at: 1, pages: document.pageCount)
    }
    guard let page = page(for: middle, nearest: true) else { return nil }
    let box = convert(page.bounds(for: displayBox), from: page)
    guard box.height > 0 else { return nil }
    return PrintedPlace(
      page: document.index(for: page) + 1, at: min(1, max(0, (middle.y - box.minY) / box.height)),
      pages: document.pageCount)
  }

  /// Scrolled there, not gone to, which would be something to go back from.
  func show(_ place: PrintedPlace) {
    guard let document, let page = document.page(at: min(place.page, document.pageCount) - 1),
      let scroll
    else { return }
    layoutDocumentView()
    let box = convert(page.bounds(for: displayBox), from: page)
    let y = scroll.contentOffset.y + box.minY + place.at * box.height - bounds.midY
    let last = scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height
    scroll.contentOffset.y = max(-scroll.adjustedContentInset.top, min(y, last))
  }
}
