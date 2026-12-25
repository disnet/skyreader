import SkyreaderKit
import SwiftUI
import UIKit
import WebKit

struct ReaderScreen: View {
  let library: LibraryModel
  @State private var reader: ReaderController
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  /// The text is taking long enough to come that the reader may want to go back.
  @State private var isSlow = false

  init(rkey: String, library: LibraryModel) {
    self.library = library
    _reader = State(initialValue: ReaderController(rkey: rkey, library: library))
  }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color(.page))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
      .toolbar(
        showsNavigation || EdgeTrial.which == 2 ? .visible : .hidden, for: .navigationBar
      )
      .navigationBackground()
      .toolbar(.hidden, for: .tabBar)
      .animation(reducesMotion ? nil : .easeOut(duration: 0.2), value: showsNavigation)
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
      .sheet(item: $reader.link) { SafariView(url: $0.url).ignoresSafeArea() }
      .alert("Selection too long to highlight", isPresented: $reader.isSelectionTooLong) {}
      .sensoryFeedback(.impact(weight: .light), trigger: reader.highlights.count)
  }

  /// For a reader who can't tap the text to ask.
  private var alwaysShowsControls: Bool { isVoiceOverOn || isSwitchControlOn }

  private var showsControls: Bool { reader.showsControls || alwaysShowsControls }

  private var showsNavigation: Bool {
    switch reader.text {
    case .loading: isSlow
    case .ready: showsControls || (isSlow && !reader.isDrawn)
    case .none, .unreachable: true
    }
  }

  @ViewBuilder private var content: some View {
    switch reader.text {
    case .loading: ProgressView().opacity(isSlow ? 1 : 0)
    case .ready:
      // The page has the whole screen and is laid out once: the bars come and go over it.
      ReaderPage(
        webView: reader.webView, isPaged: reader.settings.layout == .pages,
        isUnderNavigation: !alwaysShowsControls, showsNavigation: showsNavigation
      ) {
        // The strip has one height, so its words have a largest size.
        bar.padding(.horizontal, 16).dynamicTypeSize(...DynamicTypeSize.xxLarge)
      }
      .overlay { if isSlow, !reader.isDrawn { ProgressView() } }
      .ignoresSafeArea()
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

  @ViewBuilder private var openPageButton: some View {
    if let url = reader.save?.webURL {
      Button("Open web page", systemImage: "safari") { reader.link = WebPage(url: url) }
    }
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if reader.text == .ready { ToolbarItem { settingsMenu } }
    if let save = reader.save {
      ToolbarItem {
        Button(
          save.isArchived ? "Move to Inbox" : "Archive",
          systemImage: save.isArchived ? "tray.and.arrow.up" : "archivebox"
        ) {
          library.perform(.archive(save: save.rkey, !save.isArchived))
          if !save.isArchived { dismiss() }
        }
      }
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

  @ViewBuilder private var bar: some View {
    if reader.isSelecting {
      ViewThatFits(in: .horizontal) {
        selectionBar.labelStyle(.titleAndIcon)
        selectionBar.labelStyle(.titleOnly)
      }
      .floatingBar()
    } else if let highlight = reader.tappedHighlight {
      HStack(spacing: 0) {
        Button {
          reader.editing = highlight
        } label: {
          Label(highlight.note ?? "Add a note", systemImage: "square.and.pencil")
            .lineLimit(1).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .accessibilityLabel(highlight.note ?? "Add a note")
        .accessibilityIdentifier("bar.editNote")
        Button("Remove", role: .destructive) { reader.remove(highlight.id) }
          .frame(minHeight: 44).padding(.leading, 12)
      }
      .padding(.horizontal, 18)
      .floatingBar()
    } else if let place = reader.earlierPlace {
      let through = Double(place.paragraph) / Double(max(1, place.total))
      Button(
        "Back to where you were (\(through.formatted(.percent.precision(.fractionLength(0)))))"
      ) {
        reader.goToEarlierPlace()
      }
      .padding(.horizontal, 20).frame(minHeight: 44)
      .floatingBar()
    } else if showsControls {
      Scrubber(reader: reader).padding(.horizontal, 20).floatingBar()
    } else {
      Button {
        reader.showsControls = true
      } label: {
        PositionLabel(reader: reader).frame(minWidth: 88, minHeight: 44).contentShape(.rect)
      }
      .buttonStyle(.plain)
    }
  }

  private var selectionBar: some View {
    HStack(spacing: 2) {
      Button {
        reader.send(.highlightSelection(note: false))
      } label: {
        barLabel("Highlight", "highlighter")
          .foregroundStyle(Color(red: 0.17, green: 0.14, blue: 0))
          .background(Color(red: 0.96, green: 0.77, blue: 0.09), in: .capsule)
      }
      .accessibilityIdentifier("bar.highlight")
      Button {
        reader.send(.highlightSelection(note: true))
      } label: {
        barLabel("Note", "text.bubble")
      }
      .accessibilityIdentifier("bar.note")
      Divider().frame(height: 24)
      Button {
        // Each is grown from what was first selected, so this goes back and forth.
        let unit: SelectionUnit = reader.selectedUnit == .sentence ? .paragraph : .sentence
        reader.send(.growSelection(unit))
      } label: {
        if reader.selectedUnit == .sentence {
          barLabel("Paragraph", "text.justifyleft")
        } else {
          barLabel("Sentence", "text.alignleft")
        }
      }
      .accessibilityIdentifier("bar.grow")
    }
    .buttonStyle(.plain)
    .padding(4)
  }

  private func barLabel(_ title: String, _ icon: String) -> some View {
    Label(title, systemImage: icon)
      .font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize()
      .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 40)
      .contentShape(.capsule)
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

/// How far through, and a way to get anywhere else.
private struct Scrubber: View {
  let reader: ReaderController
  @State private var dragged: Double?

  var body: some View {
    HStack(spacing: 14) {
      Slider(
        value: Binding(get: { dragged ?? reader.fraction }, set: { dragged = $0 }),
        onEditingChanged: { editing in
          guard !editing, let target = dragged else { return }
          reader.send(.goTo(fraction: target))
          dragged = nil
        }
      )
      .accessibilityLabel("Position")
      PositionLabel(reader: reader, dragged: dragged)
    }
    .frame(minHeight: 48)
  }
}

private struct PositionLabel: View {
  let reader: ReaderController
  /// Where the reader is about to let go of the slider.
  var dragged: Double?

  var body: some View {
    let fraction = dragged ?? reader.fraction
    Group {
      if let pages = reader.pages {
        let page = dragged.map { Int(($0 * Double(pages - 1)).rounded()) + 1 } ?? reader.page ?? 1
        Text("\(page) of \(pages)").accessibilityLabel("Page \(page) of \(pages)")
      } else {
        Text(fraction, format: .percent.precision(.fractionLength(0)))
      }
    }
    .font(.footnote).monospacedDigit().foregroundStyle(.secondary)
    .accessibilityIdentifier("bar.position")
  }
}

extension View {
  /// Glass, over the page. Before iOS 26, the blur that came before it.
  @ViewBuilder fileprivate func floatingBar() -> some View {
    let bar = frame(maxWidth: 480)
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        bar.glassEffect(.regular, in: .capsule)
      } else {
        bar.background(.regularMaterial, in: .capsule).shadow(
          color: .black.opacity(0.12), radius: 12, y: 4)
      }
    #else
      bar.background(.regularMaterial, in: .capsule).shadow(
        color: .black.opacity(0.12), radius: 12, y: 4)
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

enum EdgeTrial {
  static let which = UserDefaults.standard.integer(forKey: "edge")
}

/// The web view and the bar under it, and which swipes on it are the system's.
private struct ReaderPage<Bar: View>: View {
  let webView: WKWebView
  let isPaged: Bool
  /// The navigation bar comes and goes over the page. If it's always there, the page is below.
  let isUnderNavigation: Bool
  let showsNavigation: Bool
  @ViewBuilder let bar: Bar
  /// What the screen's own shape takes at the bottom, whatever bars the app shows.
  @State private var bottom = 0.0

  var body: some View {
    WebPageView(
      webView: webView, isPaged: isPaged, isUnderNavigation: isUnderNavigation,
      showsNavigation: showsNavigation, bottom: $bottom
    )
    .overlay(alignment: .bottom) {
      bar.frame(height: PageHost.barHeight).padding(.bottom, PageHost.margin(below: bottom))
    }
  }
}

private struct WebPageView: UIViewControllerRepresentable {
  let webView: WKWebView
  let isPaged: Bool
  let isUnderNavigation: Bool
  let showsNavigation: Bool
  @Binding var bottom: Double

  func makeUIViewController(context: Context) -> PageHost { PageHost(webView: webView) }

  func updateUIViewController(_ host: PageHost, context: Context) {
    host.isPaged = isPaged
    host.isUnderNavigation = isUnderNavigation
    host.showsNavigation = showsNavigation
    host.onBottom = { bottom = $0 }
  }
}

private final class PageHost: UIViewController, UIGestureRecognizerDelegate {
  static let barHeight = 48.0

  /// Under the bar: over the home indicator where there is one, as the system's tab bar is.
  static func margin(below bottom: Double) -> Double { bottom > 0 ? 20 : 8 }

  private let webView: WKWebView
  private var isOnScreen = false
  private weak var edgeSwipe: UIGestureRecognizer?
  private weak var edgeSwipeDelegate: (any UIGestureRecognizerDelegate)?
  private var bottom: Double?
  var onBottom: ((Double) -> Void)?
  var isPaged = false { didSet { updateSwipes() } }
  var isUnderNavigation = true { didSet { view.setNeedsLayout() } }
  var showsNavigation = false { didSet { updateSwipes() } }

  init(webView: WKWebView) {
    self.webView = webView
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("Not used") }

  override func loadView() {
    view = UIView()
    view.backgroundColor = .page
    view.addSubview(webView)
  }

  override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if EdgeTrial.which == 1 { updateSwipes() }
    // The window's, not the view's, which change as bars come and go: each change would lay
    // out the whole text again.
    guard var insets = view.window?.safeAreaInsets else { return }
    if insets.bottom != bottom {
      bottom = insets.bottom
      let bottom = insets.bottom
      Task { onBottom?(bottom) }
    }
    insets.bottom = Self.margin(below: insets.bottom) + Self.barHeight
    if !isUnderNavigation, let navigation = navigationController?.navigationBar {
      insets.top = max(insets.top, navigation.convert(navigation.bounds, to: view).maxY)
    }
    let frame = view.bounds.inset(by: insets)
    if webView.frame != frame { webView.frame = frame }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    isOnScreen = true
    updateSwipes()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    isOnScreen = false
    updateSwipes()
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
    // The system turns that one off along with the navigation bar, unless someone else is
    // asked.
    let pop = navigationController?.interactivePopGestureRecognizer
    NSLog(
      "EDGE %d on=%d shows=%d enabled=%d delegate=%@ count=%d", EdgeTrial.which,
      isOnScreen ? 1 : 0, showsNavigation ? 1 : 0, pop?.isEnabled == true ? 1 : 0,
      pop?.delegate.map { "\(type(of: $0))" } ?? "nil",
      navigationController?.viewControllers.count ?? -1)
    if EdgeTrial.which == 2 {
      navigationController?.navigationBar.alpha = isOnScreen && !showsNavigation ? 0 : 1
      return
    }
    if EdgeTrial.which == 1, isOnScreen {
      if pop?.delegate !== self {
        if edgeSwipe == nil { edgeSwipeDelegate = pop?.delegate }
        edgeSwipe = pop
        pop?.delegate = self
      }
      pop?.isEnabled = true
      return
    }
    if isOnScreen, edgeSwipe == nil {
      edgeSwipe = navigationController?.interactivePopGestureRecognizer
      edgeSwipeDelegate = edgeSwipe?.delegate
      edgeSwipe?.delegate = self
    } else if !isOnScreen, let edgeSwipe {
      edgeSwipe.delegate = edgeSwipeDelegate
      self.edgeSwipe = nil
    }
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    NSLog("EDGE should begin")
    return (navigationController?.viewControllers.count ?? 0) > 1
  }
}
