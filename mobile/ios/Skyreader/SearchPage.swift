import SkyreaderKit
import SwiftUI

/// Everything saved, by the words in it, in its highlights and in the notes on them.
struct SearchPage: View {
  let open: (Save) -> Void
  @Environment(LibraryModel.self) private var model
  @State private var text = ""
  /// The keyboard is up from the start, and not again on the way back from a save.
  @State private var isTyping = false
  @State private var hasBegun = false
  /// What the phone found, and for what.
  @State private var here = LocalFinds()
  @State private var foundHere: String?
  /// What the server did. Nothing if it couldn't be asked.
  @State private var there: [SearchHit] = []
  @State private var foundThere: String?
  /// It couldn't be asked, or hasn't read everything.
  @State private var isPartial = false

  /// Its own come last, so that nothing moves when they do.
  private var hits: [SearchHit] {
    if isBlank { return [] }
    let known = here.unwanted.union(here.hits.map(\.rkey))
    return here.hits + there.filter { !known.contains($0.rkey) }
  }

  private var isDone: Bool { foundHere == text && foundThere == text }
  private var saysPartial: Bool { isDone && isPartial && model.hasTextsElsewhere }

  private var isBlank: Bool { text.allSatisfy(\.isWhitespace) }

  var body: some View {
    let hits = hits
    let passages = Dictionary(uniqueKeysWithValues: hits.map { ($0.rkey, $0.passage) })
    SaveList(
      // As they are now: one may have been archived since, or deleted.
      saves: hits.compactMap { model.library.saves[$0.rkey] },
      footnote: saysPartial ? Self.partial : nil,
      open: open
    ) { save in
      VStack(alignment: .leading, spacing: 12) {
        SaveCard(save: save, saysDone: true)
        if let passage = passages[save.rkey] ?? nil { FoundPassage(passage: passage) }
      }
    } nothing: {
      if isBlank {
        ContentUnavailableView(
          "Search your saves", systemImage: "magnifyingglass",
          description: Text("By any words in an article, your highlights or your notes."))
      } else if isDone {
        ContentUnavailableView {
          Label("No results for “\(text)”", systemImage: "magnifyingglass")
        } description: {
          Text(saysPartial ? Self.partial : "Check the spelling, or try fewer words.")
        }
      } else {
        ProgressView()
      }
    }
    .navigationTitle("Search")
    .navigationBarTitleDisplayMode(.inline)
    .searchable(
      text: $text, isPresented: $isTyping, placement: .navigationBarDrawer(displayMode: .always),
      prompt: "Search your saves"
    )
    .keepsBarWhileSearching()
    .onAppear {
      if !hasBegun { (hasBegun, isTyping) = (true, true) }
    }
    .task(id: Search(text: text, rounds: [model.libraryRound, model.textRound])) {
      await searchHere()
    }
    .task(id: Search(text: text, rounds: [model.libraryRound])) { await searchThere() }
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
  /// The way back stays in it.
  @ViewBuilder fileprivate func keepsBarWhileSearching() -> some View {
    if #available(iOS 17.1, *) {
      searchPresentationToolbarBehavior(.avoidHidingContent)
    } else {
      self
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
