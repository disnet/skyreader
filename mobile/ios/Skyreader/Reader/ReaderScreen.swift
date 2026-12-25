import SkyreaderKit
import SwiftUI
import UIKit

struct ReaderScreen: View {
  let library: LibraryModel
  @State private var reader: ReaderController
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  init(rkey: String, library: LibraryModel) {
    self.library = library
    _reader = State(initialValue: ReaderController(rkey: rkey, library: library))
  }

  var body: some View {
    content
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
      .task { await reader.load() }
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

  @ViewBuilder private var content: some View {
    switch reader.text {
    case .loading: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
    case .ready:
      VStack(spacing: 0) {
        ReaderPage(webView: reader.webView, isPaged: reader.settings.layout == .pages)
        Divider()
        // One height whatever it shows, so the page above never changes shape.
        bar.frame(height: 56).frame(maxWidth: .infinity)
      }
      // The page mustn't reflow for the note editor's keyboard.
      .ignoresSafeArea(.keyboard)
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
      HStack {
        Button("Highlight") { reader.send(.highlightSelection(note: false)) }.bold()
          .accessibilityIdentifier("bar.highlight")
        Button("Note") { reader.send(.highlightSelection(note: true)) }
          .accessibilityIdentifier("bar.note")
        Spacer()
        Button("Sentence") { reader.send(.growSelection(.sentence)) }
        Button("Paragraph") { reader.send(.growSelection(.paragraph)) }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
      .padding(.horizontal)
    } else if let highlight = reader.tappedHighlight {
      HStack {
        Button {
          reader.editing = highlight
        } label: {
          Text(highlight.note ?? "Add a note").lineLimit(2).frame(
            maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("bar.editNote")
        Button("Remove", role: .destructive) { reader.remove(highlight.id) }
      }
      .padding(.horizontal)
    } else if let place = reader.earlierPlace {
      let through = Double(place.paragraph) / Double(max(1, place.total))
      Button(
        "Back to where you were (\(through.formatted(.percent.precision(.fractionLength(0)))))"
      ) {
        reader.goToEarlierPlace()
      }
    } else {
      ProgressBar(reader: reader)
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

/// How far through, and a way to get anywhere else.
private struct ProgressBar: View {
  let reader: ReaderController
  @State private var dragged: Double?

  var body: some View {
    HStack(spacing: 12) {
      Slider(
        value: Binding(get: { dragged ?? reader.fraction }, set: { dragged = $0 }),
        onEditingChanged: { editing in
          guard !editing, let target = dragged else { return }
          reader.send(.goTo(fraction: target))
          dragged = nil
        }
      )
      .accessibilityLabel("Position")
      Text(label).font(.footnote).monospacedDigit().foregroundStyle(.secondary)
        .accessibilityIdentifier("bar.position")
    }
    .padding(.horizontal)
  }

  private var label: String {
    let fraction = dragged ?? reader.fraction
    guard let pages = reader.pages else {
      return fraction.formatted(.percent.precision(.fractionLength(0)))
    }
    let page = dragged.map { Int(($0 * Double(pages - 1)).rounded()) + 1 } ?? reader.page ?? 1
    return "Page \(page) of \(pages)"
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

/// The web view, and which swipes on it are the system's.
private struct ReaderPage: UIViewControllerRepresentable {
  let webView: ArticleWebView
  let isPaged: Bool

  func makeUIViewController(context: Context) -> Host { Host(webView: webView) }

  func updateUIViewController(_ host: Host, context: Context) { host.isPaged = isPaged }

  final class Host: UIViewController {
    private let webView: ArticleWebView
    private var isOnScreen = false
    var isPaged = false { didSet { updateSwipes() } }

    init(webView: ArticleWebView) {
      self.webView = webView
      super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    override func loadView() { view = webView }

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
    }
  }
}
