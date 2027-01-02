import SkyreaderKit
import SwiftUI
import UIKit
import WebKit

struct ReaderScreen: View {
  let library: LibraryModel
  /// Where it was opened from, if that's Home: it grew out of its place there, and goes back.
  let home: HomeReading?
  @State private var reader: ReaderController
  /// Those open before it, which are ready to go back to.
  @State private var others: [ReaderController] = []
  /// The page last opened from a link, and the one the link was in.
  @State private var linked: (page: String, source: String)?
  @State private var flying: Flying?
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  /// The text is taking long enough to come to say so.
  @State private var isSlow = false
  @State private var step = StepBack()
  @State private var layout = PageLayout()
  /// What a link's menu leaves to be done once it has gone.
  @State private var afterMenu: (() -> Void)?

  init(rkey: String, library: LibraryModel) {
    self.library = library
    home = nil
    _reader = State(initialValue: ReaderController(rkey: rkey, library: library))
  }

  init(_ piece: HomeReading.Piece, library: LibraryModel, home: HomeReading) {
    self.library = library
    self.home = home
    _reader = State(
      initialValue: ReaderController(
        rkey: piece.rkey, library: library, cover: piece.cover, look: piece.look))
  }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color(.page))
      .navigationBarTitleDisplayMode(.inline)
      .navigationBackground()
      .toolbar(.hidden, for: .tabBar)
      .toolbar {
        if let home {
          ToolbarItem(placement: .topBarLeading) {
            Button("Back", systemImage: "chevron.backward") { home.goBack() }
          }
        }
        CloseVideo(reader: reader)
      }
      .modifier(FromHome(home: home, library: library, reader: reader, readOn: layOnDesk))
      .animation(reducesMotion ? nil : .easeOut(duration: 0.25), value: isLifted)
      .animation(reducesMotion ? nil : .easeOut(duration: 0.15), value: reader.highlightBox)
      .onAppear {
        library.openPiece = reader.rkey
        layOnDesk()
      }
      .task(id: reader.rkey) { await reader.load() }
      .task(id: reader.rkey) {
        isSlow = false
        try? await Task.sleep(for: .seconds(0.6))
        if !Task.isCancelled { isSlow = true }
      }
      .overlay {
        if let flying {
          FlyingCard(title: flying.title, from: flying.from) { self.flying = nil }.id(flying.id)
        }
      }
      .onDisappear {
        reader.stopListening()
        reader.closeVideo()
        reader.rest()
        // Unless it was only looked into.
        if reader.look == nil { library.cameBack(reader.rkey) }
        if library.openPiece == reader.rkey { library.openPiece = nil }
      }
      .onChange(of: scenePhase) {
        if scenePhase == .background { reader.rest() }
        if scenePhase == .active { reader.comeBack() }
      }
      .onChange(of: prompts.deleted) { if prompts.deleted == reader.rkey { leave() } }
      // Deleted elsewhere: there's nothing left to fold.
      .onChange(of: reader.save == nil) {
        guard reader.save == nil else { return }
        reader.unfold()
        reader.hideOriginal()
      }
      .onChange(of: library.refusal) {
        if library.refusal != nil { for reader in [reader] + others { reader.redraw() } }
      }
      .sheet(item: $reader.editing) { highlight in
        NoteEditor(highlight: highlight) { reader.setNote($0, on: highlight.id) }
      }
      .sheet(item: $reader.webPage) { SafariView(url: $0.url).ignoresSafeArea() }
      .fullScreenCover(
        isPresented: Binding { reader.isShowingOriginal } set: { if !$0 { reader.hideOriginal() } }
      ) {
        if let save = reader.save { OriginalPages(save: save, library: library) }
      }
      .alert("Selection too long to highlight", isPresented: $reader.isSelectionTooLong) {}
      .alert(
        "This can’t be read aloud",
        isPresented: .init(
          get: { reader.whyNotRead != nil }, set: { _ in reader.whyNotRead = nil }),
        presenting: reader.whyNotRead
      ) { _ in
      } message: {
        Text($0)
      }
      .sensoryFeedback(.impact(weight: .light), trigger: reader.highlightCount)
      .sensoryFeedback(.selection, trigger: reader.isSelecting) { $1 }
  }

  /// For a reader who can't tap the text to ask.
  private var alwaysShowsControls: Bool { isVoiceOverOn || isSwitchControlOn }

  private var showsControls: Bool { reader.showsControls || alwaysShowsControls }

  /// The page, a little, to show what's to do with the save. Not for a highlight, which has
  /// controls of its own.
  private var isLifted: Bool {
    (reader.showsActions || alwaysShowsControls || reader.folded.isOpen || hasNoText)
      && !reader.isSelecting
      && reader.tappedID == nil
      && reader.save != nil
  }

  private var hasNoText: Bool { [.none, .unreachable].contains(reader.text) }

  private var content: some View {
    ReaderStage(
      reader: reader, step: step, save: reader.save, library: library, layout: layout,
      isLifted: isLifted, archive: archive, putAway: reader.putControlsAway,
      desk: desk, isMoving: home?.isMoving == true, page: page
    )
    .overlay {
      VStack {
        Spacer()
        wayBack
      }
      .ignoresSafeArea()
    }
  }

  @ViewBuilder private var noText: some View {
    if reader.text == .none {
      ContentUnavailableView {
        Label("No text here", systemImage: "doc.text")
      } description: {
        Text("Skyreader has the link, but not the text behind it.")
      } actions: {
        if reader.save?.kind == .pdf {
          Button("See the original", systemImage: "doc.richtext") { reader.showOriginal() }
        }
        if let url = reader.save?.webURL {
          Button("Open web page", systemImage: "safari") { reader.webPage = WebPage(url: url) }
        }
      }
    } else {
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
    let showsNavigation =
      (showsControls || !reader.isDrawn) && !step.isOut && !reader.folded.isOpen
      && home?.isMoving != true
    return ReaderPage(
      reader: reader, step: step, home: home, isPaged: reader.settings.layout == .pages,
      isOut: step.isOut || isLifted, isUnderNavigation: !alwaysShowsControls,
      showsNavigation: showsNavigation
    ) {
      layout = $0
      reader.videoHeight = $0.videoHeight
      reader.top = $0.top
    }
    .modifier(
      MediaOverPage(
        reader: reader, layout: layout, isOut: step.isOut, showsNavigation: showsNavigation))
    .overlay { highlightControls }
    .popover(
      item: $reader.tappedLink,
      attachmentAnchor: .rect(.rect(onScreen(reader.tappedLink?.box ?? .zero)))
    ) { linkMenu($0) }
    .overlay {
      if hasNoText {
        noText.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(.page))
      } else if isSlow, !reader.isDrawn {
        ProgressView()
      }
    }
    .ignoresSafeArea()
  }

  /// To where the reader was, over the text's last lines.
  @ViewBuilder private var wayBack: some View {
    if reader.earlierPlace != nil, !step.isOut, step.along == 0, !reader.folded.isOpen,
      !reader.isSelecting,
      reader.tappedID == nil
    {
      Button("Back to where you were") { reader.goToEarlierPlace() }
        .font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
        .padding(.horizontal, 18).frame(minHeight: 48)
        .contentShape(.capsule)
        .buttonStyle(.plain)
        .floats(in: .capsule)
        .padding(.horizontal, layout.origin.x)
        .padding(.bottom, layout.bottom + 12 + (isLifted ? PageLayout.stripHeight : 0))
    }
  }

  /// Off it goes, for the next on the Desk or the list under it, with a way to undo that.
  private func archive() {
    guard let save = reader.save else { return }
    if save.isArchived { return prompts.setDone(save, false, in: library) }
    let (next, side) = nextOnDesk
    let place = library.desk.pieces.firstIndex(of: save.rkey)
    let wasLoose = library.desk.loose == save.rkey
    step.leave(past: layout.height) {
      library.perform(.archive(save: save.rkey, true))
      prompts.done = .finished {
        // Deleted since: there's nothing to put back.
        guard library.library.saves[save.rkey] != nil else { return }
        library.perform(.archive(save: save.rkey, false))
        if let place { library.changeDesk { $0.putBack(save.rkey, at: place, loose: wasLoose) } }
        // Unless they've begun to read the next one, or gone back to the list.
        guard next != nil, step.stop == .back, !step.isMovingAlong, !step.isPicking else { return }
        show(save.rkey)
        step.comeIn(from: -side)
      }
      guard let next else { return close() }
      show(next)
      step.comeIn(from: side)
    }
  }

  private func close() { if let home { home.leave() } else { dismiss() } }

  /// The open one is gone.
  private func leave() {
    // As when it's archived: see `nextOnDesk`.
    let source = linked?.page == reader.rkey ? linked?.source : nil
    let onDesk = library.onDesk(around: reader.rkey).map(\.rkey)
    guard let next = onDesk.first(where: { $0 == source }) ?? onDesk.first,
      next == source || !prompts.wasDeletedLoose
    else { return close() }
    show(next)
    step.rest(at: .back)
    step.comeIn(from: 1)
  }

  // MARK: The Desk

  private var desk: DeskAround {
    let open = reader.rkey
    return DeskAround(
      library: library, open: open, pieces: library.onDesk(around: open),
      picture: { rkey in
        others.first { $0.rkey == rkey }?.picture ?? home?.pictures.kept[rkey]?.picture
      },
      show: { next in
        goOn(to: next)
        show(next)
      },
      choose: { next in
        // A link can be to the open one, or to another on the Desk.
        if next == open { return step.pick {} }
        goOn(to: next)
        library.changeDesk {
          if $0.pieces.contains(next) { $0.keep(next) } else { $0.put(next) }
        }
        step.pick { show(next) }
      },
      keep: { isKept in
        let desk = library.desk
        library.changeDesk { if isKept { $0.keep(open) } else { $0.loosen(open) } }
        // There's one loose place, and the reader only touched this piece.
        guard !isKept, let gone = desk.loose, gone != open, let save = library.library.saves[gone],
          let place = desk.pieces.firstIndex(of: gone)
        else { return }
        prompts.done = Done("Took “\(save.displayTitle)” off your Desk") {
          library.changeDesk { $0.putBack(gone, at: place, loose: false) }
        }
      })
  }

  private var nextOnDesk: (rkey: String?, side: Int) {
    let desk = desk
    // Back to the page its link was in, or to the list.
    if library.desk.isOnlyLookedInto(reader.rkey) {
      guard let linked, linked.page == reader.rkey,
        desk.pieces.contains(where: { $0.rkey == linked.source })
      else { return (nil, 0) }
      return (linked.source, -1)
    }
    return desk.after.map { ($0.rkey, 1) } ?? desk.before.map { ($0.rkey, -1) } ?? (nil, 0)
  }

  /// The one that's open lies there loose, unless it was only looked into.
  private func layOnDesk() {
    guard reader.save != nil, reader.look == nil else { return }
    library.changeDesk { $0.lay(reader.rkey) }
  }

  /// Going on to another from it, it's to come back to. Not from a link's page to the one the
  /// link was in: that's only going back.
  private func goOn(to next: String) {
    let open = reader.rkey
    guard let save = reader.save, linked?.page != open || linked?.source != next else { return }
    // Archived meanwhile somewhere else, it's off the Desk.
    guard !save.isArchived || reader.look != nil || library.desk.pieces.contains(open) else {
      return
    }
    library.changeDesk { $0.goOn(from: open) }
  }

  private func show(_ rkey: String) {
    guard rkey != reader.rkey else { return }
    let last = reader
    last.stopListening()
    last.closeVideo()
    last.rest()
    if last.look == nil { library.cameBack(last.rkey) }
    let next =
      others.first { $0.rkey == rkey }
      ?? ReaderController(
        rkey: rkey, library: library, cover: home?.pictures.kept[rkey]?.picture)
    // Each holds a whole page, so not many.
    others = Array(([last] + others.filter { $0 !== next }).prefix(2))
    next.takeOver(showsControls: isLifted)
    reader = next
    library.openPiece = rkey
    if let title = next.save?.displayTitle {
      AccessibilityNotification.Announcement(title).post()
    }
  }

  /// From a link: this page makes room, and the one it leads to comes in beside it.
  private func open(_ rkey: String) {
    let here = reader.rkey
    guard rkey != here else { return }
    goOn(to: rkey)
    linked = (page: rkey, source: here)
    library.changeDesk {
      if $0.pieces.contains(rkey), $0.loose != rkey {
        $0.put(rkey, after: here)
      } else {
        $0.take(rkey)
        $0.lay(rkey, after: here)
      }
    }
    reader.putControlsAway()
    if reducesMotion || desk.after?.rkey != rkey { return show(rkey) }
    reader.takePicture()
    step.rest(at: .back)
    Task {
      try? await Task.sleep(for: .seconds(0.4))
      step.slide(to: 1) {
        show(rkey)
        step.rest(at: .reading)
      }
    }
  }

  private func onScreen(_ box: CGRect) -> CGRect {
    box.offsetBy(dx: layout.origin.x, dy: layout.origin.y)
  }

  @ViewBuilder private var highlightControls: some View {
    if let highlight = reader.tappedHighlight, let box = reader.highlightBox {
      Beside(
        part: onScreen(box.rect),
        insets: EdgeInsets(
          top: layout.origin.y + layout.top + (reader.video == nil ? 0 : layout.videoHeight),
          leading: layout.origin.x, bottom: layout.bottom, trailing: layout.origin.x)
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
      openPage: { reader.webPage = WebPage(url: $0) }, openSave: open,
      sentToDesk: {
        let box = onScreen(link.box)
        guard !reducesMotion else { return }
        flying = Flying(
          title: library.save(of: link.address)?.displayTitle ?? link.text,
          from: CGPoint(x: box.midX, y: box.midY))
      }
    )
    .presentationCompactAdaptation(.popover)
    .onDisappear {
      afterMenu?()
      afterMenu = nil
    }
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
        TextEditor(text: $note).font(.hand()).focused($isFocused).accessibilityIdentifier("note")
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

/// What a reader opened from Home tells it, and is told.
private struct FromHome: ViewModifier {
  let home: HomeReading?
  let library: LibraryModel
  let reader: ReaderController
  let readOn: () -> Void

  func body(content: Content) -> some View {
    if let home {
      content
        .accessibilityAction(.escape) { home.goBack() }
        .onChange(of: reader.rkey) { home.current = reader.rkey }
        .onChange(of: reader.landedAt) { if let y = reader.landedAt { home.unfold(at: y) } }
        .onChange(of: reader.look == nil) { old, _ in if !old { readOn() } }
        .onChange(of: home.isClosing) {
          guard home.isClosing else { return }
          reader.putControlsAway()
          reader.deselect()
          reader.rest()
          home.isTakingPicture = true
          Task {
            await home.pictures.take(from: reader, in: library)
            home.isTakingPicture = false
          }
        }
    } else {
      content
    }
  }
}

private struct Flying: Identifiable {
  let id = UUID()
  let title: String
  let from: CGPoint
}

/// How the page sits on the screen.
struct PageLayout: Equatable {
  /// Where its top left corner is. On its side, a phone keeps as much clear on the right.
  var origin = CGPoint.zero
  /// How much of its top is under the clock and the camera.
  var top = 0.0
  /// What the bar over the page takes below that, when it's shown.
  var navigation = 0.0
  /// What's left clear beneath it.
  var bottom = 0.0
  /// The whole screen's.
  var width = 0.0
  var height = 0.0

  /// A video's, above the text: no less than YouTube allows, and leaving room to read.
  var videoHeight: Double { max(200, min((width - 2 * origin.x) * 9 / 16, 0.4 * height)) }
}

/// The web view, and which swipes on it are the system's.
struct ReaderPage: UIViewControllerRepresentable {
  let reader: ReaderController
  let step: StepBack
  let home: HomeReading?
  let isPaged: Bool
  let isOut: Bool
  /// The navigation bar comes and goes over the page. If it's always there, the page is below.
  let isUnderNavigation: Bool
  let showsNavigation: Bool
  let onLayout: (PageLayout) -> Void

  func makeUIViewController(context: Context) -> PageHost {
    PageHost(reader: reader, step: step, home: home)
  }

  func updateUIViewController(_ host: PageHost, context: Context) {
    host.reader = reader
    host.isPaged = isPaged
    host.isOut = isOut
    host.hasVideo = reader.video != nil
    host.isUnderNavigation = isUnderNavigation
    host.showsNavigation = showsNavigation
    host.onLayout = onLayout
  }
}

final class PageHost: UIViewController {
  /// Another's page takes its place in the same view: the bars belong to the screen.
  var reader: ReaderController {
    didSet {
      guard reader !== oldValue else { return }
      oldValue.webView.removeFromSuperview()
      place(webView)
      updateSwipes()
      layout = nil
      view.setNeedsLayout()
    }
  }
  private let step: StepBack
  private let home: HomeReading?
  private var webView: WKWebView { reader.webView }
  private var isOnScreen = false
  private var layout: PageLayout?
  var onLayout: ((PageLayout) -> Void)?
  var isPaged = false { didSet { if isPaged != oldValue { updateSwipes() } } }
  var isOut = false { didSet { if isOut != oldValue { updateSwipes() } } }
  /// Above the text, with a line to drag along of its own.
  var hasVideo = false { didSet { if hasVideo != oldValue { updateSwipes() } } }
  var isUnderNavigation = true {
    didSet { if isUnderNavigation != oldValue { view.setNeedsLayout() } }
  }
  var showsNavigation = true { didSet { updateNavigation() } }

  init(reader: ReaderController, step: StepBack, home: HomeReading?) {
    self.reader = reader
    self.step = step
    self.home = home
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("Not used") }

  override func loadView() {
    view = UIView()
    view.backgroundColor = .page
    place(webView)
    pull.maximumNumberOfTouches = 1
    for gesture in [pinch, pull] {
      gesture.delegate = self
      view.addGestureRecognizer(gesture)
    }
  }

  private func place(_ webView: WKWebView) {
    view.insertSubview(webView, at: 0)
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
    // The window's, not the view's, which change as bars come and go, and as the page steps
    // back: each change would lay out the whole text again.
    guard var insets = view.window?.safeAreaInsets else { return }
    // For the line that says how far through.
    insets.bottom = max(insets.bottom, 16)
    var top: CGFloat = 0
    var navigation: CGFloat = 0
    if let bar = navigationController?.navigationBar {
      // On the screen it belongs to, which may still be growing out of its place on Home.
      navigation = max(
        0, bar.convert(bar.bounds, to: navigationController?.view).maxY - insets.top)
    }
    if isUnderNavigation {
      swap(&top, &insets.top)
    } else {
      insets.top += navigation
      navigation = 0
    }
    let bottom = insets.bottom
    // What's always there isn't over the text.
    if !isUnderNavigation { insets.bottom += PageLayout.stripHeight }
    let frame = view.bounds.inset(by: insets)
    if webView.frame != frame { webView.frame = frame }
    let layout = PageLayout(
      origin: frame.origin, top: top, navigation: navigation, bottom: bottom,
      width: view.bounds.width, height: view.bounds.height)
    guard layout != self.layout else { return }
    self.layout = layout
    Task { onLayout?(layout) }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    isOnScreen = true
    // All over the screen, as the system's is.
    if home != nil, swipe.view == nil {
      swipe.maximumNumberOfTouches = 1
      swipe.delegate = self
      navigationController?.view.addGestureRecognizer(swipe)
    }
    updateSwipes()
    updateNavigation()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    isOnScreen = false
    updateSwipes()
    updateNavigation()
  }

  // MARK: Stepping back

  private lazy var pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
  private lazy var pull = UIPanGestureRecognizer(target: self, action: #selector(pulled))

  @objc private func pinched() {
    switch pinch.state {
    case .began: takeOver()
    case .changed: step.move(to: min(1, (1 - pinch.scale) / 0.45))
    case .ended: step.rest(at: step.amount > 0.35 ? .back : .reading)
    case .cancelled, .failed: step.rest(at: .reading)
    default: break
    }
  }

  @objc private func pulled() {
    let up = -pull.translation(in: view.window).y
    switch pull.state {
    case .began: takeOver()
    case .changed: step.pull(by: up)
    case .ended: step.letGo(after: up, towards: up - 0.2 * pull.velocity(in: view.window).y)
    case .cancelled, .failed: step.rest(at: .reading)
    default: break
    }
  }

  private func takeOver() {
    stopScrolling()
    step.move(to: 0)
  }

  /// The fingers are no longer scrolling the text. In pages they weren't, and mustn't start.
  private func stopScrolling() {
    if webView.scrollView.isScrollEnabled {
      webView.scrollView.isScrollEnabled = false
      webView.scrollView.isScrollEnabled = true
    }
    reader.deselect()
  }

  // MARK: Back to its place on Home

  private lazy var swipe = UIPanGestureRecognizer(target: self, action: #selector(swiped))
  private var isFromEdge = false

  @objc private func swiped() {
    let along = swipe.translation(in: view.window).x
    switch swipe.state {
    case .began:
      stopScrolling()
      home?.hold()
    case .changed: home?.pull(by: along)
    case .ended: home?.letGo(after: along, speed: swipe.velocity(in: view.window).x)
    case .cancelled, .failed: home?.letGo(after: 0, speed: 0)
    default: break
    }
  }

  /// From the screen's edge always. From anywhere else only where it can't be meant for the
  /// text, as it is in pages, or for the Desk, under the lifted page.
  private func canSwipeBack(from touch: UITouch) -> Bool {
    guard !step.isOut, home?.isMoving == false else { return false }
    let point = touch.location(in: view)
    if isOut, point.y > view.bounds.height - PageLayout.stripHeight - (layout?.bottom ?? 0) {
      return false
    }
    // As far in as the page leaves alone (BACK_EDGE_PX in mobile/reader/pages.ts).
    isFromEdge = point.x < 16
    if hasVideo, let layout,
      point.y < layout.origin.y + layout.top + layout.navigation + layout.videoHeight
    {
      return isFromEdge
    }
    return isFromEdge || (!isPaged && !reader.folded.isOpen)
  }

  /// Whether there's something at that point which goes back to its own start first, such as
  /// a wide table.
  private func hasScrolledAside(at point: CGPoint) -> Bool {
    var hit = webView.hitTest(point, with: nil)
    while let view = hit, view !== webView.scrollView {
      if let scroll = view as? UIScrollView, scroll.contentOffset.x > 1 { return true }
      hit = view.superview
    }
    return false
  }

  private func updateSwipes() {
    webView.scrollView.isScrollEnabled = !isPaged
    // From iOS 26 a swipe anywhere on a screen goes back, which is the same swipe that
    // turns to the previous page, or goes along the collections. The one from the screen's
    // edge stays.
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        navigationController?.interactiveContentPopGestureRecognizer?.isEnabled =
          !((isPaged || isOut || hasVideo) && isOnScreen)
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

extension PageHost: UIGestureRecognizerDelegate {
  /// Decided as the finger lands: by the time it has moved, so has the text.
  func gestureRecognizer(
    _ gesture: UIGestureRecognizer, shouldReceive touch: UITouch
  ) -> Bool {
    if gesture == swipe { return canSwipeBack(from: touch) }
    return gesture == pinch || reader.isDoneScrolling
  }

  func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    if gesture == swipe {
      let velocity = swipe.velocity(in: view.window)
      guard velocity.x > 1.5 * abs(velocity.y), !reader.isSelecting else { return false }
      return isFromEdge
        || (reader.tappedID == nil && !hasScrolledAside(at: swipe.location(in: webView)))
    }
    guard reader.save != nil || reader.post != nil, !reader.isSelecting else { return false }
    if gesture == pinch { return pinch.scale < 1 }
    // Not one of a highlight's handles.
    guard reader.tappedID == nil else { return false }
    let velocity = pull.velocity(in: view.window)
    return -velocity.y > 2 * abs(velocity.x)
  }

  func gestureRecognizer(
    _ gesture: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { true }
}
