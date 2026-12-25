import SkyreaderKit
import SwiftUI
import UIKit
import WebKit

struct ReaderScreen: View {
  let library: LibraryModel
  let openSave: (String) -> Void
  @State private var reader: ReaderController
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  /// The text is taking long enough to come to say so.
  @State private var isSlow = false
  @State private var panelSize = ReaderPanel.Size.bar
  @State private var layout = PageLayout()
  /// What a link's menu leaves to be done once it has gone.
  @State private var afterMenu: (() -> Void)?

  init(rkey: String, library: LibraryModel, openSave: @escaping (String) -> Void) {
    self.library = library
    self.openSave = openSave
    _reader = State(initialValue: ReaderController(rkey: rkey, library: library))
  }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color(.page))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
      .navigationBackground()
      .toolbar(.hidden, for: .tabBar)
      .animation(reducesMotion ? nil : .easeOut(duration: 0.25), value: showsPanel)
      .animation(reducesMotion ? nil : .easeOut(duration: 0.2), value: blursTop)
      .animation(reducesMotion ? nil : .easeOut(duration: 0.15), value: reader.highlightBox)
      .task { await reader.load() }
      .task {
        try? await Task.sleep(for: .seconds(0.6))
        isSlow = true
      }
      .onDisappear { reader.rest() }
      .onChange(of: scenePhase) { if scenePhase == .background { reader.rest() } }
      .onChange(of: library.refusal) { if library.refusal != nil { reader.redraw() } }
      .sheet(item: $reader.editing) { highlight in
        NoteEditor(highlight: highlight) { reader.setNote($0, on: highlight.id) }
      }
      .sheet(item: $reader.webPage) { SafariView(url: $0.url).ignoresSafeArea() }
      .alert("Selection too long to highlight", isPresented: $reader.isSelectionTooLong) {}
      .sensoryFeedback(.impact(weight: .light), trigger: reader.highlights.count)
      .sensoryFeedback(.selection, trigger: reader.isSelecting) { $1 }
  }

  /// For a reader who can't tap the text to ask.
  private var alwaysShowsControls: Bool { isVoiceOverOn || isSwitchControlOn }

  private var showsControls: Bool { reader.showsControls || alwaysShowsControls }

  /// Not over a highlight's own controls.
  private var showsPanel: Bool {
    (reader.showsActions || alwaysShowsControls || panelSize != .bar) && !reader.isSelecting
      && reader.tappedID == nil && reader.save != nil
  }

  /// If the bar's always there, the text is below it.
  private var blursTop: Bool { reader.showsControls && !alwaysShowsControls }

  @ViewBuilder private var content: some View {
    switch reader.text {
    case .loading: ProgressView().opacity(isSlow ? 1 : 0)
    case .ready:
      ZStack {
        page
        if showsPanel, panelSize != .bar {
          Color.black.opacity(0.12).contentShape(.rect)
            .onTapGesture { closePanel() }
            .ignoresSafeArea()
            .accessibilityHidden(true)
            .transition(.opacity)
        }
        // Clear of the keyboard, and of nothing else.
        GeometryReader { panel(in: $0.size) }.ignoresSafeArea(.container)
        VStack {
          Spacer()
          ProgressLine(reader: reader)
        }
        .padding(.horizontal, layout.origin.x + 20).padding(.bottom, layout.bottom - 6)
        .ignoresSafeArea()
        .allowsHitTesting(false)
      }
    case .none:
      ContentUnavailableView {
        Label("No text here", systemImage: "doc.text")
      } description: {
        Text("Skyreader has the link, but not the text behind it.")
      } actions: {
        openPageButton
      }
    case .unreachable:
      ContentUnavailableView {
        Label("Not on this phone", systemImage: "wifi.slash")
      } description: {
        Text("The text arrives when you’re back online.")
      } actions: {
        Button("Try again") { Task { await reader.load() } }
      }
    }
  }

  /// The page has the whole screen and is laid out once: the bars come and go over it.
  private var page: some View {
    ReaderPage(
      webView: reader.webView, isPaged: reader.settings.layout == .pages,
      isUnderNavigation: !alwaysShowsControls, showsNavigation: showsControls || !reader.isDrawn
    ) {
      layout = $0
      reader.top = $0.top
    }
    .overlay(alignment: .top) {
      if blursTop {
        EdgeBlur(edge: .top).frame(height: layout.top + 84).transition(.opacity)
      }
    }
    .overlay(alignment: .bottom) {
      // Not at the end of the text, where the last lines are left clear.
      if showsPanel, blursTop {
        EdgeBlur(edge: .bottom).frame(height: layout.bottom + ReaderPanel.barHeight + 40)
          .transition(.opacity)
      }
    }
    .overlay { highlightControls }
    .popover(
      item: $reader.tappedLink,
      attachmentAnchor: .rect(.rect(onScreen(reader.tappedLink?.box ?? .zero)))
    ) { linkMenu($0) }
    .overlay { if isSlow, !reader.isDrawn { ProgressView() } }
    .ignoresSafeArea()
  }

  @ViewBuilder private var openPageButton: some View {
    if let url = reader.save?.webURL {
      Button("Open web page", systemImage: "safari") { reader.webPage = WebPage(url: url) }
    }
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if reader.text == .ready { ToolbarItem { settingsMenu } }
    if let save = reader.save {
      // Those over the text come with the text.
      if reader.text != .ready { ToolbarItem { archiveButton(save) } }
      ToolbarItem {
        Menu {
          Button(
            save.shelved ? "Take off Shelf" : "Add to Shelf",
            systemImage: save.shelved ? "books.vertical.fill" : "books.vertical"
          ) {
            library.perform(.shelve(save: save.rkey, !save.shelved))
          }
          openPageButton
          if let url = save.webURL { ShareLink(item: url) }
        } label: {
          Label("More", systemImage: "ellipsis")
        }
      }
    }
  }

  private func archiveButton(_ save: Save) -> some View {
    Button(
      save.isArchived ? "Move to Inbox" : "Archive",
      systemImage: save.isArchived ? "tray.and.arrow.up" : "archivebox"
    ) {
      archive(save)
    }
  }

  /// Over the text's last lines: the way back to where the reader was, and what to do with
  /// the save.
  private func panel(in screen: CGSize) -> some View {
    VStack(spacing: 10) {
      if reader.earlierPlace != nil, panelSize == .bar, !reader.isSelecting, reader.tappedID == nil
      {
        Button("Back to where you were") { reader.goToEarlierPlace() }
          .font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
          .padding(.horizontal, 18).frame(minHeight: 48)
          .contentShape(.capsule)
          .buttonStyle(.plain)
          .floats(in: .capsule)
          .padding(.bottom, showsPanel ? 0 : layout.bottom + 12)
      }
      if showsPanel, let save = reader.save {
        ReaderPanel(
          save: save, library: library, size: $panelSize,
          // Up to the navigation bar's buttons, which are over it all.
          room: screen.height - layout.origin.y - (blursTop ? layout.top + 52 : layout.top + 8),
          foot: layout.bottom, isOverKeyboard: screen.height < layout.height - 60,
          archive: { archive(save) }, putAway: reader.putControlsAway
        )
        .transition(
          reducesMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
      }
    }
    .padding(.horizontal, layout.origin.x)
    .frame(width: screen.width, height: screen.height, alignment: .bottom)
  }

  private func closePanel() {
    withAnimation(reducesMotion ? nil : .snappy) { panelSize = .bar }
  }

  private func archive(_ save: Save) {
    library.perform(.archive(save: save.rkey, !save.isArchived))
    if !save.isArchived { dismiss() }
  }

  private func onScreen(_ box: CGRect) -> CGRect {
    box.offsetBy(dx: layout.origin.x, dy: layout.origin.y)
  }

  @ViewBuilder private var highlightControls: some View {
    if let highlight = reader.tappedHighlight, let box = reader.highlightBox {
      Beside(
        part: onScreen(box.rect),
        insets: EdgeInsets(
          top: layout.origin.y + layout.top, leading: layout.origin.x, bottom: layout.bottom,
          trailing: layout.origin.x)
      ) {
        // Its "Copied" isn't the next one's.
        HighlightControls(reader: reader, highlight: highlight).id(highlight.id)
      }
      .transition(.opacity)
    }
  }

  private func linkMenu(_ link: TappedLink) -> some View {
    LinkMenu(
      link: link, library: library, source: reader.save, then: { afterMenu = $0 },
      openPage: { reader.webPage = WebPage(url: $0) }, openSave: openSave
    )
    .presentationCompactAdaptation(.popover)
    .onDisappear {
      afterMenu?()
      afterMenu = nil
    }
  }

  private var settingsMenu: some View {
    Menu {
      Picker("Layout", selection: $reader.settings.layout) {
        Text("Pages").tag(ReaderSettings.Layout.pages)
        Text("Scrolling").tag(ReaderSettings.Layout.scroll)
      }
      Picker("Font", selection: $reader.settings.font) {
        Text("Serif").tag(ReaderSettings.Font.serif)
        Text("Sans").tag(ReaderSettings.Font.sans)
      }
      ControlGroup {
        sizeButton("Smaller text", "textformat.size.smaller", by: -2)
        sizeButton("Larger text", "textformat.size.larger", by: 2)
      }
    } label: {
      Label("Text", systemImage: "textformat.size")
    }
    .menuActionDismissBehavior(.disabled)
  }

  private func sizeButton(_ title: String, _ icon: String, by step: Int) -> some View {
    let size = reader.settings.fontSize + step
    return Button(title, systemImage: icon) { reader.settings.fontSize = size }
      .disabled(!ReaderSettings.sizes.contains(size))
  }
}

/// How far through. It only says so: turning pages, or scrolling, is how to get anywhere.
private struct ProgressLine: View {
  let reader: ReaderController
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    GeometryReader { line in
      Capsule().fill(Color(.tertiarySystemFill))
      Capsule().fill(Color.accentColor)
        // A dot at the start, which is a place too.
        .frame(width: max(line.size.height, line.size.width * reader.progress))
    }
    .frame(height: 3)
    // A page's turn, at its own pace (TURN_MS in shared/reader/paginator.ts). Scrolling moves
    // it a frame at a time.
    .animation(
      reader.settings.layout == .pages && !reducesMotion
        ? .timingCurve(0.22, 1, 0.36, 1, duration: 0.34) : nil, value: reader.progress
    )
    .accessibilityElement()
    .accessibilityLabel("Position")
    .accessibilityValue(position)
    .accessibilityIdentifier("position")
  }

  private var position: String {
    if let page = reader.page, let pages = reader.pages { return "Page \(page) of \(pages)" }
    return reader.fraction.formatted(.percent.precision(.fractionLength(0)))
  }
}

extension View {
  /// Glass, over the page. Before iOS 26, the blur that came before it.
  @ViewBuilder func floats(in shape: some Shape) -> some View {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        glassEffect(.regular, in: shape)
      } else {
        background(.regularMaterial, in: shape)
          .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
      }
    #else
      background(.regularMaterial, in: shape)
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
    #endif
  }
}

extension View {
  /// Before iOS 26 the bar's clear unless it knows of something under it, and it doesn't of
  /// a web view.
  @ViewBuilder fileprivate func navigationBackground() -> some View {
    if #available(iOS 26.0, *) {
      self
    } else {
      toolbarBackground(.visible, for: .navigationBar)
    }
  }
}

extension UIColor {
  /// The reader page's own background (`--bg` in mobile/reader/reader.css).
  fileprivate static let page = UIColor {
    $0.userInterfaceStyle == .dark ? UIColor(white: 26 / 255, alpha: 1) : .white
  }
}

private struct NoteEditor: View {
  let highlight: ReaderHighlight
  let save: (String) -> Void
  @State private var note = ""
  @FocusState private var isFocused: Bool
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 12) {
        Text(highlight.selector.exact.replacing(/\s+/, with: " "))
          .font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
        TextEditor(text: $note).focused($isFocused).accessibilityIdentifier("note")
      }
      .padding()
      .navigationTitle("Note")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            save(note.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
          }
        }
      }
    }
    .presentationDetents([.medium, .large])
    .interactiveDismissDisabled(note != highlight.note ?? "")
    .onAppear {
      note = highlight.note ?? ""
      isFocused = true
    }
  }
}

/// How the page sits on the screen.
struct PageLayout: Equatable {
  /// Where its top left corner is. On its side, a phone keeps as much clear on the right.
  var origin = CGPoint.zero
  /// How much of its top is under the clock and the camera.
  var top = 0.0
  /// What's left clear beneath it.
  var bottom = 0.0
  /// The whole screen's.
  var height = 0.0
}

/// The web view, and which swipes on it are the system's.
private struct ReaderPage: UIViewControllerRepresentable {
  let webView: WKWebView
  let isPaged: Bool
  /// The navigation bar comes and goes over the page. If it's always there, the page is below.
  let isUnderNavigation: Bool
  let showsNavigation: Bool
  let onLayout: (PageLayout) -> Void

  func makeUIViewController(context: Context) -> PageHost { PageHost(webView: webView) }

  func updateUIViewController(_ host: PageHost, context: Context) {
    host.isPaged = isPaged
    host.isUnderNavigation = isUnderNavigation
    host.showsNavigation = showsNavigation
    host.onLayout = onLayout
  }
}

private final class PageHost: UIViewController {
  private let webView: WKWebView
  private var isOnScreen = false
  private var layout: PageLayout?
  var onLayout: ((PageLayout) -> Void)?
  var isPaged = false { didSet { updateSwipes() } }
  var isUnderNavigation = true { didSet { view.setNeedsLayout() } }
  var showsNavigation = true { didSet { updateNavigation() } }

  init(webView: WKWebView) {
    self.webView = webView
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("Not used") }

  override func loadView() {
    view = UIView()
    view.backgroundColor = .page
    view.addSubview(webView)
    #if compiler(>=6.2)
      // The text goes right up the screen, with nothing drawn over its first lines.
      if #available(iOS 26.0, *) { webView.scrollView.topEdgeEffect.isHidden = true }
    #endif
  }

  override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    // The window's, not the view's, which change as bars come and go: each change would lay
    // out the whole text again.
    guard var insets = view.window?.safeAreaInsets else { return }
    // For the line that says how far through.
    insets.bottom = max(insets.bottom, 16)
    var top: CGFloat = 0
    if isUnderNavigation {
      swap(&top, &insets.top)
    } else if let navigation = navigationController?.navigationBar {
      insets.top = max(insets.top, navigation.convert(navigation.bounds, to: view).maxY)
    }
    let bottom = insets.bottom
    // What's always there isn't over the text.
    if !isUnderNavigation { insets.bottom += ReaderPanel.barHeight }
    let frame = view.bounds.inset(by: insets)
    if webView.frame != frame { webView.frame = frame }
    let layout = PageLayout(
      origin: frame.origin, top: top, bottom: bottom, height: view.bounds.height)
    guard layout != self.layout else { return }
    self.layout = layout
    Task { onLayout?(layout) }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    isOnScreen = true
    updateSwipes()
    updateNavigation()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    isOnScreen = false
    updateSwipes()
    updateNavigation()
  }

  private func updateSwipes() {
    webView.scrollView.isScrollEnabled = !isPaged
    // From iOS 26 a swipe anywhere on a screen goes back, which is the same swipe that
    // turns to the previous page. The one from the screen's edge stays.
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        navigationController?.interactiveContentPopGestureRecognizer?.isEnabled =
          !(isPaged && isOnScreen)
      }
    #endif
  }

  /// Made clear rather than hidden: without a navigation bar the system has no swipe back
  /// from the edge either.
  private func updateNavigation() {
    guard let bar = navigationController?.navigationBar else { return }
    let alpha = isOnScreen && !showsNavigation ? 0.0 : 1
    guard bar.alpha != alpha else { return }
    let change = { bar.alpha = alpha }
    if UIAccessibility.isReduceMotionEnabled {
      change()
    } else {
      UIView.animate(
        withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction],
        animations: change)
    }
  }
}
