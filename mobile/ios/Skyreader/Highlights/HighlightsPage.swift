import SkyreaderKit
import SwiftUI
import UIKit

/// All the reader has highlighted, by what it's in. A passage opens the text around it.
struct HighlightsPage: View {
  let handle: String
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []
  @State private var text = ""
  /// What's typed, once the reader pauses: with thousands of them, a search takes a moment.
  @State private var sought = ""

  var body: some View {
    NavigationStack(path: $opened) {
      HighlightList(handle: handle, opened: $opened, text: sought)
        .leadingTitle("Highlights") { $0 }
        .searchable(
          text: $text, placement: .navigationBarDrawer(displayMode: .always),
          prompt: "Search highlights and notes"
        )
        .task(id: text) {
          if !text.isEmpty { try? await Task.sleep(for: .seconds(0.15)) }
          if !Task.isCancelled { sought = text }
        }
        .opensSaves(of: model, $opened)
    }
  }
}

private struct HighlightList: View {
  let handle: String
  @Binding var opened: [Opened]
  let text: String
  @Environment(LibraryModel.self) private var model
  @Environment(HomeReading.self) private var home
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  @AppStorage("highlights-sort") private var sort = HighlightSort.newest
  @State private var chosen: HighlightFilter?
  /// The saves with all of theirs shown.
  @State private var unfolded: Set<String> = []
  @State private var tagging: HighlightID?
  /// A public one, to be sure of first.
  @State private var removing: HighlightID?
  @State private var noting: HighlightID?
  @FocusState private var writing: String?

  /// How many of a save's are shown at first, once there are at least two more.
  private static let few = 3

  var body: some View {
    let all = model.library.highlighted(sort: sort)
    let tags = all.tags
    let filters = filters(all, tags)
    // One with nothing left in it is gone from the row too.
    let filter = chosen.flatMap { chosen in filters.first { $0.isSame(as: chosen) } }
    let isSearching = !text.allSatisfy(\.isWhitespace)
    let isAll = filter == nil && !isSearching
    let found = isAll ? all : model.library.highlighted(matching: text, only: filter, sort: sort)
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let problem = model.problem {
          Text(problem).font(.subheadline).foregroundStyle(Color(.groundDim))
            .padding(.horizontal, 20).padding(.bottom, 10)
        }
        if !filters.isEmpty { chips(filters, filter) }
        if isAll, !all.isEmpty { top(all.pinned) }
        ForEach(found) { card($0, isWhole: !isAll) }
      }
      .frame(maxWidth: 700).frame(maxWidth: .infinity)
      .padding(.bottom, 24)
      .buttonStyle(.plain)
    }
    .background(Color(.ground))
    .scrollDismissesKeyboard(.interactively)
    .refreshes(model)
    .overlay {
      if all.isEmpty {
        WhyEmpty {
          ContentUnavailableView(
            "Nothing highlighted yet", systemImage: "highlighter",
            description: Text("Hold the text while you’re reading to highlight it."))
        }
      } else if found.isEmpty {
        ContentUnavailableView.search(text: text)
      }
    }
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        sortMenu
        AccountMenu(handle: handle)
      }
      ToolbarItemGroup(placement: .keyboard) {
        if writing != nil {
          Spacer()
          Button("Done") { writing = nil }
        }
      }
    }
    .onChange(of: writing) { old, new in
      // Unless it's another's turn already.
      if new == nil, noting?.id == old { noting = nil }
    }
    // Or it would be back by itself, once something has it again.
    .onChange(of: filter == nil) { if filter == nil { chosen = nil } }
    .sheet(item: $tagging) { HighlightTags(id: $0) }
    .confirmationDialog(
      "Remove this highlight?",
      isPresented: .init(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      titleVisibility: .visible, presenting: removing
    ) { id in
      Button("Remove", role: .destructive) { _ = model.remove(id) }
    } message: { _ in
      Text("It’s public on Margin, and will be gone from there too.")
    }
  }

  // MARK: What's shown

  private func filters(_ all: [HighlightedSave], _ tags: [Tag]) -> [HighlightFilter] {
    let highlights = all.lazy.flatMap(\.highlights)
    var filters: [HighlightFilter] = []
    if highlights.contains(where: { $0.note != nil }) { filters.append(.noted) }
    if highlights.contains(where: \.isPublic) { filters.append(.published) }
    return filters + tags.map { .tag($0.name) }
  }

  private var sortMenu: some View {
    Menu {
      Picker("Sort", selection: $sort) {
        ForEach(HighlightSort.allCases, id: \.self) { Text($0.title) }
      }
    } label: {
      Label("Sort", systemImage: "arrow.up.arrow.down")
    }
    .accessibilityValue(Text(sort.title))
    .accessibilityIdentifier("sort-highlights")
  }

  private func chips(_ filters: [HighlightFilter], _ filter: HighlightFilter?) -> some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(filters, id: \.self) { each in
          let isOn = each == filter
          Button {
            chosen = isOn ? nil : each
          } label: {
            each.name.font(.subheadline.weight(isOn ? .semibold : .regular))
              .foregroundStyle(isOn ? Color(.systemBackground) : .primary)
              .padding(.horizontal, 14).frame(minHeight: 36)
              .background(isOn ? Color.accentColor : Color(.chip), in: .capsule)
              .padding(.vertical, 4).contentShape(.rect)
          }
          .accessibilityAddTraits(isOn ? .isSelected : [])
        }
      }
    }
    .contentMargins(.horizontal, 16, for: .scrollContent)
    .scrollIndicators(.hidden)
    .padding(.vertical, 6)
  }

  // MARK: Before the list

  @ViewBuilder private func top(_ pinned: [KeptHighlight]) -> some View {
    if !model.library.highlightsToLookBackOn(1).isEmpty {
      Button {
        opened = [.lookBack]
      } label: {
        HStack(spacing: 14) {
          Image(systemName: "rectangle.stack").font(.title3).foregroundStyle(Color(.note))
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 2) {
            Text("Look back").font(.headline)
            Text("A few you haven’t seen in a while").font(.footnote).foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
          Chevron()
        }
        .modifier(CardPart(isFirst: true, isLast: true))
      }
      .accessibilityIdentifier("look-back")
      .padding(.top, 8)
    }
    if !pinned.isEmpty {
      heading("Pinned")
      ScrollView(.horizontal) {
        LazyHStack(alignment: .top, spacing: 12) { ForEach(pinned) { pin($0) } }
          .scrollTargetLayout()
      }
      .scrollTargetBehavior(.viewAligned)
      .contentMargins(.horizontal, 16, for: .scrollContent)
      .scrollIndicators(.hidden)
    }
    heading("All highlights").padding(.bottom, -14)
  }

  private func heading(_ title: LocalizedStringKey) -> some View {
    Text(title).font(.title3.bold()).accessibilityAddTraits(.isHeader)
      .padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 10)
  }

  @ScaledMetric(relativeTo: .body) private var pinWidth = 252.0

  private func pin(_ highlight: KeptHighlight) -> some View {
    Button {
      open(highlight, in: .pins)
    } label: {
      VStack(alignment: .leading, spacing: 12) {
        Passage(words: highlight.words, lines: 5).spot(.listedWords(highlight.id, .pins), in: home)
        Spacer(minLength: 0)
        Text(model.library.saves[highlight.id.save]?.displayTitle ?? "").font(.footnote)
          .foregroundStyle(.secondary).lineLimit(1)
      }
      .padding(16)
      .frame(width: min(pinWidth, 320), alignment: .leading).frame(minHeight: 112)
      .background(Color(.chip), in: .rect(cornerRadius: 22, style: .continuous))
      .contentShape(.rect)
    }
    .contentShape(.contextMenuPreview, .rect(cornerRadius: 22, style: .continuous))
    .contextMenu { actions(highlight, canNote: false) }
    .spot(.listed(highlight.id, .pins), in: home)
    .accessibilityHint("Opens the text around it")
    .accessibilityIdentifier("pinned-highlight")
  }

  // MARK: The list

  /// Its rows are the list's own, so that a book with hundreds needn't be drawn all at once.
  @ViewBuilder private func card(_ item: HighlightedSave, isWhole: Bool) -> some View {
    let count = item.highlights.count
    let isFolded = !isWhole && count > Self.few + 1 && !unfolded.contains(item.id)
    let shown = isFolded ? Array(item.highlights.prefix(Self.few)) : item.highlights
    header(item).padding(.top, 14)
    ForEach(shown) { highlight in
      row(highlight, isLast: !isFolded && highlight.id == shown.last?.id)
    }
    if isFolded {
      Button {
        withAnimation(reducesMotion ? nil : .easeOut(duration: 0.25)) {
          _ = unfolded.insert(item.id)
        }
      } label: {
        Text("\(count - Self.few) more").foregroundStyle(Color.accentColor)
          .modifier(CardPart(isLast: true))
      }
      .accessibilityHint(item.save.displayTitle)
    }
  }

  private func header(_ item: HighlightedSave) -> some View {
    let last = item.highlights.last?.createdAt ?? 0
    let age = SaveAge(Date(timeIntervalSince1970: last / 1000)).title
    return Button {
      stopTyping()
      home.open(item.save.rkey, at: .highlighted(item.id))
    } label: {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(item.save.displayTitle).font(.headline).lineLimit(2)
          Text([item.save.byline, age].compactMap { $0 }.joined(separator: " · "))
            .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        Chevron()
      }
      .modifier(CardPart(isFirst: true))
    }
    .spot(.highlighted(item.id), in: home)
    .accessibilityIdentifier("highlighted-save")
  }

  private func row(_ highlight: KeptHighlight, isLast: Bool) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        open(highlight, in: .list)
      } label: {
        passage(highlight).spot(.listedWords(highlight.id, .list), in: home).contentShape(.rect)
      }
      .accessibilityHint("Opens the text around it")
      .accessibilityIdentifier("listed-highlight")
      if noting == highlight.id {
        NoteField(highlight: ReaderHighlight(highlight), writing: $writing) {
          model.setNote($0, on: highlight.id)
        }
      } else if let note = highlight.note {
        Button {
          write(on: highlight)
        } label: {
          Text(note).font(.hand()).foregroundStyle(Color(.note)).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .accessibilityHint("Edits the note")
      }
      let marks = marks(of: highlight)
      if !marks.isEmpty {
        Text(marks.joined(separator: "   ")).font(.footnote).foregroundStyle(.secondary)
      }
    }
    .modifier(CardPart(isLast: isLast))
    .contentShape(.contextMenuPreview, .rect(cornerRadius: 22, style: .continuous))
    .contextMenu { actions(highlight, canNote: true) }
    .spot(.listed(highlight.id, .list), in: home)
  }

  /// Whole when it was searched for: what was found may be a long way in.
  private func passage(_ highlight: KeptHighlight) -> Passage {
    let words = text.split(whereSeparator: \.isWhitespace).map(String.init)
    return Passage(words: highlight.words, lines: words.isEmpty ? 9 : nil, found: words)
  }

  private func marks(of highlight: KeptHighlight) -> [String] {
    var marks = highlight.tags.map { "#" + $0 }
    if highlight.isPublic { marks.insert(String(localized: "Public on Margin"), at: 0) }
    if highlight.pace == .never { marks.append(String(localized: "Not in Look back")) }
    return marks
  }

  // MARK: What can be done with one

  @ViewBuilder private func actions(_ highlight: KeptHighlight, canNote: Bool) -> some View {
    let isPinned = highlight.pinnedAt != nil
    Button(isPinned ? "Unpin" : "Pin", systemImage: isPinned ? "pin.slash" : "pin") {
      withAnimation(reducesMotion ? nil : .default) { model.pin(highlight.id, !isPinned) }
    }
    Button("Tags…", systemImage: "tag") { tagging = highlight.id }
    if canNote {
      Button(highlight.note == nil ? "Write a note" : "Edit note", systemImage: "square.and.pencil")
      {
        write(on: highlight)
      }
    }
    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = highlight.words }
    if highlight.pace == .never {
      Button("Put back in Look back", systemImage: "eye") {
        model.setPace(.later, of: highlight.id)
      }
    } else {
      Button("Leave out of Look back", systemImage: "eye.slash") {
        model.setPace(.never, of: highlight.id)
      }
    }
    Button("Remove", systemImage: "trash", role: .destructive) { remove(highlight) }
  }

  private func open(_ highlight: KeptHighlight, in listing: HomeReading.Listing) {
    let passage = listing == .pins ? Passage(words: highlight.words, lines: 5) : passage(highlight)
    stopTyping()
    home.look(at: highlight.id, passage: passage, in: listing)
  }

  /// What was opened is over this page, and the keyboard would be over that.
  private func stopTyping() {
    UIApplication.shared.sendAction(
      #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
  }

  private func write(on highlight: KeptHighlight) {
    noting = highlight.id
    // Once the field is there.
    Task { writing = highlight.id.id }
  }

  private func remove(_ highlight: KeptHighlight) {
    if highlight.isPublic {
      removing = highlight.id
      return
    }
    writing = nil
    // What was being written goes with it first.
    Task {
      let undo = model.remove(highlight.id)
      prompts.done = Done("Highlight removed", undo: undo)
    }
  }
}

extension ReaderHighlight {
  /// For its note.
  init(_ highlight: KeptHighlight) {
    self.init(
      id: highlight.id.id, selector: QuoteSelector(exact: highlight.words),
      createdAt: highlight.createdAt, note: highlight.note)
  }
}

extension HighlightFilter {
  fileprivate var name: Text {
    switch self {
    case .noted: Text("With notes")
    case .published: Text("On Margin")
    case .tag(let tag): Text(verbatim: "#" + tag)
    }
  }
}

extension HighlightSort {
  fileprivate var title: LocalizedStringKey {
    switch self {
    case .newest: "Newest first"
    case .oldest: "Oldest first"
    case .title: "By title"
    }
  }
}

private struct Chevron: View {
  var body: some View {
    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
      .accessibilityHidden(true)
  }
}

/// A row of a card, with what of the card's edges it has.
private struct CardPart: ViewModifier {
  var isFirst = false
  var isLast = false

  func body(content: Content) -> some View {
    let top: CGFloat = isFirst ? 22 : 0
    let bottom: CGFloat = isLast ? 22 : 0
    let shape = UnevenRoundedRectangle(
      topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom,
      topTrailingRadius: top, style: .continuous)
    return
      content
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(16)
      .background(Color(.chip), in: shape)
      .overlay(alignment: .top) { if !isFirst { Divider().padding(.horizontal, 16) } }
      .contentShape(.rect)
      .padding(.horizontal, 16)
  }
}

/// A highlight's tags, among all the reader has used, on highlights or saves.
private struct HighlightTags: View {
  let id: HighlightID
  @Environment(LibraryModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var sought = ""
  /// In the order they were when this was opened, its own first.
  @State private var names: [String] = []

  private var typed: String { sought.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let found = typed.isEmpty ? names : names.filter { $0.localizedStandardContains(typed) }
    let isThere = names.contains { $0.lowercased() == typed.lowercased() }
    NavigationStack {
      List {
        Section {
          TextField("Find or create a tag", text: $sought)
            .textInputAutocapitalization(.never).submitLabel(.done)
            .onSubmit(create)
            .accessibilityIdentifier("find-highlight-tag")
          if !isThere, Save.isTag(typed) {
            Button("Create “\(typed)”", systemImage: "plus.circle", action: create)
              .accessibilityIdentifier("new-highlight-tag")
          }
        }
        Section { ForEach(found, id: \.self) { row($0) } }
      }
      .navigationTitle("Tags")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
    .onAppear { names = known }
  }

  private func row(_ name: String) -> some View {
    let isOn = model.library.highlight(id)?.tags.contains { $0.lowercased() == name.lowercased() }
    return Button {
      model.tag(id, name, on: isOn != true)
    } label: {
      HStack {
        Text(name).foregroundStyle(Color.primary)
        Spacer()
        if isOn == true { Image(systemName: "checkmark").fontWeight(.semibold) }
      }
      .contentShape(.rect)
    }
    .accessibilityAddTraits(isOn == true ? .isSelected : [])
  }

  private var known: [String] {
    let library = model.library
    let all =
      (library.highlight(id)?.tags ?? []) + library.highlighted().tags.map(\.name)
      + library.tags().map(\.name)
    var seen: Set<String> = []
    return all.filter { seen.insert($0.lowercased()).inserted }
  }

  private func create() {
    guard Save.isTag(typed) else { return }
    let name = names.first { $0.lowercased() == typed.lowercased() } ?? typed
    if !names.contains(name) { names.insert(name, at: 0) }
    model.tag(id, name, on: true)
    sought = ""
  }
}
