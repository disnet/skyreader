import SkyreaderKit
import SwiftUI

/// Everything saved, by the words in it, in its highlights and in the notes on them. Until
/// something is typed, the ways to what has no tab. What's found opens over the tabs, as from Home:
/// from iOS 26, the field would be at the top on the way back from a page of its own.
struct SearchPage: View {
  let home: HomeReading
  let showHighlights: () -> Void
  let lookBack: () -> Void
  @AppStorage private var recent: RecentSearches
  @Environment(LibraryModel.self) private var model
  @State private var isFinding = false
  @State private var text = ""
  /// Before iOS 26.
  @State private var isTyping = false
  /// What the phone found, and for what.
  @State private var here = LocalFinds()
  @State private var foundHere: String?
  /// What the server did. Nothing if it couldn't be asked.
  @State private var there: [SearchHit] = []
  @State private var foundThere: String?
  /// It couldn't be asked, or hasn't read everything.
  @State private var isPartial = false

  init(
    did: String, home: HomeReading, showHighlights: @escaping () -> Void,
    lookBack: @escaping () -> Void
  ) {
    self.home = home
    self.showHighlights = showHighlights
    self.lookBack = lookBack
    _recent = AppStorage(wrappedValue: RecentSearches(), RecentSearches.key(for: did))
  }

  /// Its own come last, so that nothing moves when they do.
  private var hits: [SearchHit] {
    let known = here.unwanted.union(here.hits.map(\.rkey))
    return here.hits + there.filter { !known.contains($0.rkey) }
  }

  private var isDone: Bool { foundHere == text && foundThere == text }
  private var saysPartial: Bool { isDone && isPartial && model.hasTextsElsewhere }

  private var isBlank: Bool { text.allSatisfy(\.isWhitespace) }

  var body: some View {
    NavigationStack {
      ZStack {
        if isBlank { ways } else { results }
      }
      .navigationTitle("Search")
      .navigationBarTitleDisplayMode(.inline)
      .hasSearchField(for: $text, isTyping: $isTyping)
      .task(id: Search(text: text, rounds: [model.libraryRound, model.textRound])) {
        await searchHere()
      }
      .task(id: Search(text: text, rounds: [model.libraryRound])) { await searchThere() }
    }
    // Each time the reader comes to the tab.
    .onAppear { isTyping = true }
    .sheet(isPresented: $isFinding) { FindSite() }
  }

  private var results: some View {
    let hits = hits
    let passages = Dictionary(uniqueKeysWithValues: hits.map { ($0.rkey, $0.passage) })
    return SaveList(
      // As they are now: one may have been archived since, or deleted.
      saves: hits.compactMap { model.library.saves[$0.rkey] },
      footnote: saysPartial ? Self.partial : nil,
      open: {
        recent.add(text)
        stopTyping()
        home.open($0.rkey, at: .found($0.rkey))
      }
    ) { save in
      VStack(alignment: .leading, spacing: 12) {
        SaveCard(save: save, saysDone: true)
        if let passage = passages[save.rkey] ?? nil { FoundPassage(passage: passage) }
      }
      .spot(.found(save.rkey), in: home)
    } nothing: {
      if isDone {
        ContentUnavailableView {
          Label("No results for “\(text)”", systemImage: "magnifyingglass")
        } description: {
          Text(saysPartial ? Self.partial : "Check the spelling, or try fewer words.")
        }
      } else {
        ProgressView()
      }
    }
  }

  // MARK: Before anything is typed

  /// What was looked for lately, and the parts of the app that have no tab. A new one goes here.
  private var ways: some View {
    List {
      if !recent.all.isEmpty {
        Section {
          ForEach(recent.all, id: \.self) { words in
            Button {
              text = words
            } label: {
              Text(words).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .accessibilityIdentifier("recent-search")
            .listRowBackground(Color(.chip))
          }
        } header: {
          HStack {
            heading("Recent")
            Spacer()
            Button("Clear") { recent = RecentSearches() }
              .font(.subheadline).foregroundStyle(Color.accentColor).textCase(nil)
              .accessibilityLabel("Clear recent searches")
          }
        }
      }
      Section {
        let highlighted = model.library.highlighted()
        way("Highlights", "highlighter", about(highlighted), showHighlights)
        if !model.library.highlightsToLookBackOn(1).isEmpty {
          way("Look back", "rectangle.stack", Text("A few you haven’t seen in a while"), lookBack)
        }
        way("Find a site", "plus", Text("Something new to follow in Feeds")) { isFinding = true }
      } header: {
        heading("Look around")
      }
    }
    .listStyle(.insetGrouped)
    .buttonStyle(.plain)
    .onGround()
    .scrollDismissesKeyboard(.interactively)
  }

  private func heading(_ title: LocalizedStringKey) -> some View {
    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Color(.groundDim))
      .textCase(nil)
  }

  private func about(_ highlighted: [HighlightedSave]) -> Text {
    let count = highlighted.reduce(0) { $0 + $1.highlights.count }
    guard count > 0 else { return Text("Passages you mark as you read") }
    let passages = count == 1 ? "1 passage" : "\(count.formatted()) passages"
    let saves = highlighted.count == 1 ? "1 save" : "\(highlighted.count.formatted()) saves"
    return Text("\(passages) from \(saves)")
  }

  private func way(
    _ name: LocalizedStringKey, _ image: String, _ about: Text, _ go: @escaping () -> Void
  ) -> some View {
    Button(action: go) {
      HStack(spacing: 14) {
        Image(systemName: image).font(.title3).frame(width: 28).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(name)
          about.font(.footnote).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
        Chevron()
      }
      .frame(minHeight: 44).contentShape(.rect)
    }
    .accessibilityIdentifier("look-around")
    .listRowBackground(Color(.chip))
  }

  private static let partial =
    "Some of your saves’ text isn’t on this phone, so it wasn’t searched."

  /// Done again when the library changes, or has been asked after.
  private struct Search: Equatable {
    let text: String
    let rounds: [Int]
  }

  private func searchHere() async {
    guard !isBlank else { return }
    do {
      // Until the reader stops typing.
      if foundHere != text { try await Task.sleep(for: .milliseconds(150)) }
      repeat {
        let finds = await model.search(text)
        try Task.checkCancellation()
        here = finds
        // Then those that weren't ready.
      } while await model.prepareSearch()
      try Task.checkCancellation()
      foundHere = text
    } catch {}
  }

  private func searchThere() async {
    guard !isBlank else {
      (there, foundThere) = ([], nil)
      return
    }
    // Once is enough, unless something was missing.
    guard foundThere != text || isPartial else { return }
    do {
      try await Task.sleep(for: .milliseconds(400))
      let answer = await model.searchServer(text)
      try Task.checkCancellation()
      there = answer?.hits ?? []
      isPartial = answer?.isWhole != true
      foundThere = text
    } catch {}
  }
}

extension View {
  /// From iOS 26 the field is where the tabs were, and they see to the keyboard (`searchesAtOnce`).
  @ViewBuilder fileprivate func hasSearchField(
    for text: Binding<String>, isTyping: Binding<Bool>
  ) -> some View {
    if #available(iOS 26.0, *) {
      searchable(text: text, prompt: "Search your saves")
    } else {
      searchable(
        text: text, isPresented: isTyping, placement: .navigationBarDrawer(displayMode: .always),
        prompt: "Search your saves")
    }
  }
}

/// A few of the words around what was looked for.
private struct FoundPassage: View {
  let passage: SearchPassage

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      if passage.source == .note {
        Image(systemName: "square.and.pencil").accessibilityLabel("Your note:")
      }
      Text(words).lineLimit(4)
    }
    .font(.subheadline).foregroundStyle(.secondary)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var words: AttributedString {
    passage.runs.reduce(into: AttributedString()) { words, run in
      var part = AttributedString(run.text)
      if run.match {
        part.font = .subheadline.weight(.semibold)
        part.foregroundColor = .primary
      }
      if passage.source == .highlight {
        part.backgroundColor = Color(.passage)
        part.foregroundColor = .primary
      }
      words += part
    }
  }
}
