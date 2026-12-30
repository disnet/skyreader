import SkyreaderKit
import SwiftUI

/// The page folded down to its highlights or its headings, and its way there and back: each
/// goes between its place in the text and its place on the folded page.
@MainActor @Observable
final class FoldedText {
  enum Kind { case highlights, contents }

  private(set) var kind: Kind?
  private(set) var outline = ReaderOutline()
  /// 1 with everything where it is in the text, 0 with it folded.
  private(set) var spread = 1.0
  private(set) var isClosing = false
  /// Being chosen, for something to be done with several.
  var picked: Set<String>?
  /// Just now, which can be undone.
  var removed: [JSONValue] = []
  /// How many words each crease folds away: before each highlight, and after the last.
  private(set) var folds: [Int] = []
  @ObservationIgnored private let send: (ReaderCommand) -> Void
  @ObservationIgnored private var opening: Kind?
  @ObservationIgnored private var landing: Task<Void, Never>?

  init(send: @escaping (ReaderCommand) -> Void) { self.send = send }

  var isOpen: Bool { kind != nil }

  /// It opens once the page has said what's in it.
  func open(_ kind: Kind) {
    if isOpen {
      picked = nil
      self.kind = kind
    } else {
      opening = kind
      send(.outline)
    }
  }

  /// The highlights have changed, or the page was drawn again.
  func refresh() { if isOpen || opening != nil { send(.outline) } }

  func take(_ outline: ReaderOutline) {
    self.outline = outline
    folds = (outline.highlights.map(\.before) + [outline.after]).map(Self.words)
    guard let opening else { return }
    self.opening = nil
    picked = nil
    removed = []
    spread = 1
    isClosing = false
    withAnimation(.easeOut(duration: 0.2)) { kind = opening }
  }

  func gather() { animate { spread = 0 } }

  /// To the text, with `item` staying at `y` on the screen, or else as it was.
  func close(at item: FoldedItem?, y: Double) {
    guard isOpen, !isClosing, landing == nil else { return }
    picked = nil
    removed = []
    guard let item else { return unfold() }
    send(.show(item, y: y))
    // It answers with where everything has got to.
    landing = Task {
      try? await Task.sleep(for: .seconds(0.4))
      if !Task.isCancelled { unfold() }
    }
  }

  func land(_ highlights: [Double], _ headings: [Double]) {
    guard landing != nil else { return }
    for (index, y) in highlights.enumerated() where index < outline.highlights.count {
      outline.highlights[index].y = y
    }
    for (index, y) in headings.enumerated() where index < outline.headings.count {
      outline.headings[index].y = y
    }
    unfold()
  }

  private static func words(in lines: [String]) -> Int {
    lines.reduce(0) { count, line in
      // Chinese, Japanese and Thai have no spaces between words.
      guard line.contains(/[\u{0E00}-\u{0EFF}\u{3040}-\u{30FF}\u{3400}-\u{9FFF}]/) else {
        return count + line.split(separator: " ").count
      }
      var words = 0
      line.enumerateSubstrings(
        in: line.startIndex..., options: [.byWords, .substringNotRequired]
      ) { _, _, _, _ in words += 1 }
      return count + words
    }
  }

  private func unfold() {
    landing?.cancel()
    landing = nil
    isClosing = true
    animate { spread = 1 }
    Task {
      try? await Task.sleep(for: .seconds(UIAccessibility.isReduceMotionEnabled ? 0.25 : 0.45))
      kind = nil
      isClosing = false
    }
  }

  private func animate(_ change: () -> Void) {
    if UIAccessibility.isReduceMotionEnabled {
      spread = 0
      return
    }
    withAnimation(.spring(duration: 0.45, bounce: 0.05), change)
  }
}

struct FoldedPage: View {
  let reader: ReaderController
  let save: Save
  let layout: PageLayout
  let height: Double
  let keyboard: Double
  /// Those opened again, by the highlight after them. The last is after them all.
  @State private var opened: Set<String> = []
  /// Where each is on the screen.
  @State private var places = Places()
  @FocusState private var writing: String?
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  private final class Places { var tops: [FoldedItem: Double] = [:] }
  private let last = "after"

  private var folded: FoldedText { reader.folded }

  var body: some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          Text(save.displayTitle).font(.system(.title2, design: .serif, weight: .bold))
            .accessibilityAddTraits(.isHeader)
            .padding(.bottom, 10)
          kinds.padding(.bottom, 10)
          if folded.kind == .contents { contents } else { highlights }
        }
        .frame(maxWidth: 672, alignment: .leading).frame(maxWidth: .infinity)
        .padding(.horizontal, layout.origin.x + 24)
        .padding(.top, layout.origin.y + layout.top + 12)
        .padding(.bottom, max(keyboard, layout.bottom + PageLayout.stripHeight) + 24)
      }
      .coordinateSpace(.named("folded"))
      .scrollDismissesKeyboard(.interactively)
      .buttonStyle(.plain)
      .background(Color(.page))
      .opacity(folded.isClosing ? 0 : 1)
      .animation(.easeOut(duration: 0.25), value: folded.isClosing)
      .allowsHitTesting(!folded.isClosing)
      .accessibilityAction(.escape) { reader.unfold() }
      .onAppear {
        // The one nearest the middle of the screen stays about where it is.
        if let (item, y) = nearest {
          scroll.scrollTo(item, anchor: UnitPoint(x: 0, y: min(max(y / height, 0.18), 0.6)))
        }
        folded.gather()
      }
      .onChange(of: save.highlights.count) { reader.catchUp() }
      .onChange(of: keyboard) {
        guard keyboard > 0, let writing else { return }
        withAnimation {
          // Just over the keyboard and its bar.
          scroll.scrollTo(
            writing, anchor: UnitPoint(x: 0, y: max(0.2, (height - keyboard - 24) / height)))
        }
      }
      .toolbar {
        ToolbarItemGroup(placement: .keyboard) {
          Spacer()
          Button("Done") { writing = nil }
        }
      }
    }
    .transition(.opacity)
  }

  private var nearest: (FoldedItem, Double)? {
    let all =
      folded.kind == .contents
      ? folded.outline.headings.enumerated().map { (FoldedItem.heading($0.offset), $0.element.y) }
      : folded.outline.highlights.map { (FoldedItem.highlight($0.id), $0.y) }
    return all.min { abs($0.1 - 0.4 * height) < abs($1.1 - 0.4 * height) }
  }

  /// Which it's folded to, if there are headings to fold it to.
  private var kinds: some View {
    HStack(spacing: 0) {
      if folded.outline.headings.isEmpty {
        Text(highlightsTitle).foregroundStyle(.secondary)
      } else {
        kindButton(highlightsTitle, .highlights)
        kindButton("Contents", .contents)
      }
    }
    .font(.subheadline.weight(.semibold))
    .padding(3)
    .background {
      if !folded.outline.headings.isEmpty { Capsule().fill(Color(.tertiarySystemFill)) }
    }
  }

  private var highlightsTitle: String {
    if let picked = folded.picked { return "\(picked.count) selected" }
    let count = reader.highlightCount
    return count == 0 ? "Highlights" : count == 1 ? "1 highlight" : "\(count) highlights"
  }

  private func kindButton(_ title: String, _ kind: FoldedText.Kind) -> some View {
    let isOn = folded.kind == kind
    return Button {
      folded.open(kind)
    } label: {
      Text(title).lineLimit(1).frame(maxWidth: .infinity, minHeight: 36)
        .background {
          if isOn {
            Capsule().fill(Color(.chip)).shadow(color: .black.opacity(0.12), radius: 2, y: 1)
          }
        }
        .contentShape(.rect)
    }
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }

  // MARK: Highlights

  @ViewBuilder private var highlights: some View {
    let kept = reader.highlights
    let all = Dictionary(kept.map { ($0.id, $0) }) { first, _ in first }
    let found = folded.outline.highlights
    let open = Set(
      save.highlights.filter { $0["marginRkey"]?.string != nil }.compactMap { $0["id"]?.string })
    if all.isEmpty {
      Text("Nothing marked yet. Press and hold the text to highlight it.")
        .foregroundStyle(.secondary).padding(.vertical, 20)
    }
    ForEach(Array(found.enumerated()), id: \.element.id) { index, place in
      if let highlight = all[place.id] {
        crease(place.before, words: folded.folds[index], before: place.id)
        row(highlight, y: place.y, isPublic: open.contains(place.id))
      }
    }
    if !all.isEmpty { crease(folded.outline.after, words: folded.folds.last ?? 0, before: last) }
    let lost = kept.filter { highlight in !found.contains { $0.id == highlight.id } }
    if !lost.isEmpty {
      Text("No longer in the text").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
        .padding(.top, 20)
      ForEach(lost) { row($0, y: nil, isPublic: open.contains($0.id)) }
    }
  }

  @ViewBuilder private func crease(_ text: [String], words: Int, before id: String) -> some View {
    if !text.isEmpty {
      let isOpen = opened.contains(id)
      Button {
        withAnimation(reducesMotion ? nil : .easeOut(duration: 0.3)) {
          if isOpen { opened.remove(id) } else { opened.insert(id) }
        }
      } label: {
        HStack(spacing: 10) {
          CreaseLines()
          Text(isOpen ? "Fold away" : words == 1 ? "1 word" : "\(words) words")
            .font(.footnote).foregroundStyle(.secondary).fixedSize()
          CreaseLines()
        }
        .frame(minHeight: 44).contentShape(.rect)
      }
      .accessibilityHint(isOpen ? "" : "Shows the text folded away here")
      .disabled(folded.picked != nil)
      .opacity(1 - folded.spread)
      if isOpen {
        // A book's can be long.
        LazyVStack(alignment: .leading, spacing: 14) {
          ForEach(Array(text.enumerated()), id: \.offset) { Text($0.element) }
        }
        .font(.system(.body, design: .serif)).foregroundStyle(.secondary).lineSpacing(5)
        .padding(.bottom, 14)
      }
    }
  }

  private func row(_ highlight: ReaderHighlight, y: Double?, isPublic: Bool) -> some View {
    let item = FoldedItem.highlight(highlight.id)
    let isPicked = folded.picked?.contains(highlight.id) ?? false
    return HStack(alignment: .top, spacing: 14) {
      if folded.picked != nil {
        Image(systemName: isPicked ? "checkmark.circle.fill" : "circle").font(.title3)
          .foregroundStyle(isPicked ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.secondary))
          .padding(.top, 6).accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 0) {
        Button {
          if folded.picked != nil {
            folded.picked?.formSymmetricDifference([highlight.id])
          } else if y != nil {
            reader.unfold(at: item, y: (places.tops[item] ?? 0) + 4 - layout.origin.y)
          }
        } label: {
          Text(marked(highlight.words)).font(.system(.body, design: .serif)).lineSpacing(6)
            .multilineTextAlignment(.leading)
            .padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        // One that's no longer in the text has nowhere to go to.
        .allowsHitTesting(folded.picked != nil || y != nil)
        .accessibilityRemoveTraits(folded.picked == nil && y == nil ? .isButton : [])
        .accessibilityHint(
          folded.picked != nil || y == nil ? "" : "Goes to it in the text"
        )
        .accessibilityAddTraits(isPicked ? .isSelected : [])
        .accessibilityIdentifier("passage")
        if folded.picked == nil {
          NoteField(highlight: highlight, writing: $writing) {
            reader.setNote($0, on: highlight.id)
          }
          .id(highlight.id)
          .opacity(1 - folded.spread)
        } else if let note = highlight.note {
          Text(note).font(.hand()).foregroundStyle(Color(.note)).padding(.vertical, 7)
        }
        if isPublic {
          Label("Public on Margin", systemImage: "globe").font(.footnote)
            .foregroundStyle(.secondary).padding(.bottom, 6)
        }
      }
    }
    .modifier(travel(item, y))
    .id(item)
  }

  private func marked(_ text: String) -> AttributedString {
    var text = AttributedString(text)
    text.backgroundColor = Color(.passage)
    return text
  }

  // MARK: Contents

  private var contents: some View {
    ForEach(Array(folded.outline.headings.enumerated()), id: \.offset) { index, heading in
      let item = FoldedItem.heading(index)
      Button {
        reader.unfold(at: item, y: (places.tops[item] ?? 0) + 11 - layout.origin.y)
      } label: {
        VStack(alignment: .leading, spacing: 1) {
          Text(heading.text).font(.system(.title3, design: .serif, weight: .bold))
            .multilineTextAlignment(.leading)
          let count = heading.highlights
          let marks = count == 1 ? "1 highlight" : "\(count) highlights"
          let parts = (heading.isHere ? ["You are here"] : []) + (count > 0 ? [marks] : [])
          if !parts.isEmpty {
            Text(parts.joined(separator: ", ")).font(.subheadline)
              .foregroundStyle(heading.isHere ? Color.accentColor : .secondary)
              .opacity(1 - folded.spread)
          }
        }
        .padding(.vertical, 11).frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .overlay(alignment: .top) { Divider().opacity(1 - folded.spread) }
      .modifier(travel(item, heading.y))
      .id(item)
    }
  }

  private func travel(_ item: FoldedItem, _ y: Double?) -> Travel {
    // One a long way off comes from just past the screen's edge.
    let from = y.map { min(max($0 + layout.origin.y, -height), height) }
    return Travel(from: from, spread: folded.spread) { [places] in places.tops[item] = $0 }
  }
}

/// Puts something where it is in the text, or on its way from there.
private struct Travel: ViewModifier {
  let from: Double?
  let spread: Double
  let note: @MainActor (Double) -> Void

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: Double.self) {
        $0.frame(in: .named("folded")).minY
      } action: {
        note($0)
      }
      .visualEffect { [from, spread] content, place in
        let here = place.frame(in: .named("folded")).minY
        return content.offset(y: ((from ?? here) - here) * spread)
      }
  }
}

private struct CreaseLines: View {
  var body: some View {
    VStack(spacing: 4) {
      Color(.separator).frame(height: 1)
      Color(.separator).frame(height: 1)
    }
    .accessibilityHidden(true)
  }
}

/// Kept when the reader is done with it, not letter by letter.
struct NoteField: View {
  let highlight: ReaderHighlight
  let writing: FocusState<String?>.Binding
  let keep: (String) -> Void
  @State private var note = ""
  /// As the library last had it. If it isn't what's here, the reader is changing it.
  @State private var known = ""
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    TextField("Add a note", text: $note, axis: .vertical)
      .font(.hand()).foregroundStyle(Color(.note))
      .padding(.vertical, 8)
      .focused(writing, equals: highlight.id)
      .accessibilityLabel("Note")
      .accessibilityIdentifier("folded-note")
      .onChange(of: highlight.note, initial: true) {
        if note == known { note = highlight.note ?? "" }
        known = highlight.note ?? ""
      }
      .onChange(of: writing.wrappedValue) { old, _ in if old == highlight.id { finish() } }
      .onChange(of: scenePhase) { if scenePhase != .active { finish() } }
      .onDisappear(perform: finish)
  }

  private func finish() {
    guard note != known else { return }
    note = note.trimmingCharacters(in: .whitespacesAndNewlines)
    known = note
    keep(note)
  }
}

/// Under the folded page: the way back, and what to do with several highlights.
struct FoldedStrip: View {
  let reader: ReaderController
  @State private var hasCopied = false
  @State private var isPublishing = false
  @Environment(PublicActs.self) private var acts

  private var folded: FoldedText { reader.folded }

  var body: some View {
    HStack(spacing: 0) {
      if let picked = folded.picked {
        Group {
          tool(hasCopied ? "Copied" : "Copy", hasCopied ? "checkmark" : "doc.on.doc") {
            copy(picked)
          }
          if reader.save?.webURL != nil {
            tool("Post", "bubble") {
              reader.composer = .bluesky(reader.highlightsInOrder(picked).map(\.id))
            }
            if reader.isPublic(picked) {
              tool("Make private", "lock") { reader.make(picked, public: false, acts) }
            } else {
              tool("Publish", "globe") { isPublishing = true }
            }
          }
          tool("Remove", "trash") { reader.remove(picked) }.foregroundStyle(.red)
        }
        .disabled(picked.isEmpty || acts.isBusy)
        .confirmationDialog(
          picked.count == 1 ? "Publish this highlight?" : "Publish these highlights?",
          isPresented: $isPublishing, titleVisibility: .visible
        ) {
          Button("Publish on Margin") { reader.make(picked, public: true, acts) }
        } message: {
          Text(
            "Anyone can see what you publish on Margin, with your notes. You can make it private again."
          )
        }
        tool("Done", "checkmark.circle") { folded.picked = nil }
      } else if !folded.removed.isEmpty {
        let count = folded.removed.count
        let wasPublic = folded.removed.contains { $0["marginRkey"]?.string != nil }
        Text(
          wasPublic
            ? "Removed, on Margin too"
            : count == 1 ? "Removed 1 highlight" : "Removed \(count) highlights"
        )
        .padding(.leading, 12)
        Spacer(minLength: 0)
        word(wasPublic ? "Bring back, private" : "Undo") { reader.putBackRemoved() }
          .foregroundStyle(Color.accentColor)
      } else {
        word("Back to the text") { reader.unfold() }
        Spacer(minLength: 0)
        if folded.kind == .highlights, reader.highlightCount > 0 {
          word(hasCopied ? "Copied" : "Copy all") { copy(nil) }
          word("Select") { folded.picked = [] }
        }
      }
    }
    .font(.subheadline)
    .lineLimit(1).minimumScaleFactor(0.8)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .sensoryFeedback(.success, trigger: hasCopied) { $1 }
    .sensoryFeedback(.selection, trigger: folded.picked)
    .allowsHitTesting(!folded.isClosing)
    .task(id: folded.removed) {
      guard !folded.removed.isEmpty else { return }
      AccessibilityNotification.Announcement("Removed").post()
      let isSlow = UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
      try? await Task.sleep(for: .seconds(isSlow ? 20 : 5))
      if !Task.isCancelled { folded.removed = [] }
    }
    .task(id: hasCopied) {
      guard hasCopied else { return }
      try? await Task.sleep(for: .seconds(1.2))
      hasCopied = false
    }
  }

  private func copy(_ ids: Set<String>?) {
    reader.copy(ids)
    hasCopied = true
  }

  private func word(_ title: LocalizedStringKey, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).fontWeight(.semibold).padding(.horizontal, 12).frame(height: 48)
        .contentShape(.rect)
    }
  }

  private func tool(
    _ title: LocalizedStringKey, _ icon: String, _ action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      VStack(spacing: 3) {
        Image(systemName: icon).font(.body).frame(height: 22).accessibilityHidden(true)
        Text(title).font(.caption2)
      }
      .fontWeight(.medium)
      .frame(maxWidth: .infinity).frame(height: 48).contentShape(.rect)
    }
  }
}
