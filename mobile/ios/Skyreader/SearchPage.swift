import SkyreaderKit
import SwiftUI

/// Everything saved, by the words in it, in its highlights and in the notes on them.
struct SearchPage: View {
  @Environment(LibraryModel.self) private var model
  @State private var opened: [Opened] = []
  @State private var text = ""
  @State private var hits: [SearchHit] = []
  /// What `hits` are all there is for.
  @State private var searched: String?
  /// The server couldn't be asked, and has texts the phone doesn't.
  @State private var isPartial = false

  private var isBlank: Bool { text.allSatisfy(\.isWhitespace) }

  var body: some View {
    let passages = Dictionary(uniqueKeysWithValues: hits.map { ($0.rkey, $0.passage) })
    NavigationStack(path: $opened) {
      SaveList(
        // As they are now: one may have been archived since, or deleted.
        saves: isBlank ? [] : hits.compactMap { model.library.saves[$0.rkey] },
        footnote: isPartial && searched == text ? Self.partial : nil,
        open: { opened = [.save($0.rkey)] }
      ) { save in
        VStack(alignment: .leading, spacing: 12) {
          SaveCard(save: save, saysArchived: true, saysShelved: true)
          if let passage = passages[save.rkey] ?? nil { FoundPassage(passage: passage) }
        }
      } nothing: {
        if isBlank {
          ContentUnavailableView(
            "Search your Library", systemImage: "magnifyingglass",
            description: Text("By any words in an article, your highlights or your notes."))
        } else if searched == text {
          ContentUnavailableView {
            Label("No results for “\(text)”", systemImage: "magnifyingglass")
          } description: {
            Text(isPartial ? Self.partial : "Check the spelling, or try fewer words.")
          }
        } else {
          ProgressView()
        }
      }
      .leadingTitle("Search") { $0 }
      .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always))
      .task(id: text) { await search() }
      .opensSaves(of: model, $opened)
    }
  }

  private static let partial =
    "Archived articles you haven’t opened on this phone were searched without their text."

  private func search() async {
    // Come back to, the results are as they were left.
    guard searched != text else { return }
    guard !isBlank else {
      (hits, searched, isPartial) = ([], text, false)
      return
    }
    searched = nil
    do {
      // Until the reader stops typing.
      try await Task.sleep(for: .milliseconds(150))
      var here = await model.search(text)
      try Task.checkCancellation()
      hits = here
      if await model.prepareSearch() {
        here = await model.search(text)
        try Task.checkCancellation()
        hits = here
      }
      try await Task.sleep(for: .milliseconds(250))
      let more = await model.searchServer(text)
      try Task.checkCancellation()
      let known = Set(here.map(\.rkey))
      hits = here + (more ?? []).filter { !known.contains($0.rkey) }
      isPartial = more == nil && model.hasTextsElsewhere
      searched = text
    } catch {}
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
      if passage.source == .highlight { part.backgroundColor = Color(.passage) }
      words += part
    }
  }
}
