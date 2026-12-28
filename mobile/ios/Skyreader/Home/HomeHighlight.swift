import SkyreaderKit
import SwiftUI

/// One old highlight, with the text it's from a tap away.
struct HomeHighlight<Titled: View>: View {
  let home: HomeReading
  /// Puts it under its title, when there's one to show.
  let titled: (AnyView) -> Titled
  @Environment(LibraryModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  /// It stays until the reader asks for another, or it's gone.
  @State private var chosen: HighlightID?
  @State private var isWriting = false
  @FocusState private var writing: String?

  init(home: HomeReading, @ViewBuilder titled: @escaping (AnyView) -> Titled) {
    self.home = home
    self.titled = titled
  }

  private struct Shown {
    let id: HighlightID
    let save: Save
    let highlight: ReaderHighlight
  }

  private var shown: Shown? {
    guard let chosen, let save = model.library.saves[chosen.save],
      let kept = save.highlight(chosen.id), kept.canBeRevisited,
      let highlight = ReaderHighlight(kept)
    else { return nil }
    return Shown(id: chosen, save: save, highlight: highlight)
  }

  /// How many there are, while there's none here: one that comes may be the first.
  private var isWaiting: Int? {
    shown == nil ? model.library.saves.values.reduce(0) { $0 + $1.highlights.count } : nil
  }

  var body: some View {
    ZStack {
      if let shown { titled(AnyView(card(shown))) }
    }
    .onChange(of: isWaiting, initial: true) {
      if isWaiting != nil { chosen = model.library.highlightToRevisit() }
    }
  }

  private func card(_ shown: Shown) -> some View {
    let highlight = shown.highlight
    return VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        Button {
          writing = nil
          home.look(at: shown.id, passage: Passage(words: highlight.words))
        } label: {
          VStack(alignment: .leading, spacing: 10) {
            Passage(words: highlight.words).spot(.words, in: home)
            Text(source(shown)).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
              .multilineTextAlignment(.leading)
          }
          .contentShape(.rect)
        }
        .accessibilityHint("Opens the text around it")
        .accessibilityIdentifier("home-highlight")
        if isWriting || highlight.note?.isEmpty == false {
          NoteField(highlight: highlight, writing: $writing) { model.setNote($0, on: shown.id) }
            .id(shown.id)
            .padding(.top, 2)
        }
      }
      .id(shown.id)
      .transition(.opacity)
      Divider().padding(.top, 14)
      HStack {
        Button(
          writing != nil ? "Done" : highlight.note?.isEmpty == false ? "Edit note" : "Write a note"
        ) {
          if writing != nil { return writing = nil }
          isWriting = true
          // Once the field is there.
          Task { writing = highlight.id }
        }
        Spacer()
        Button("Another") { another(after: shown.id) }
      }
      .buttonStyle(CardButton())
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 16).padding(.top, 18)
    .background(
      Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 22, style: .continuous)
    )
    .spot(.highlight, in: home)
    .onChange(of: writing) { if writing == nil { isWriting = false } }
  }

  private func source(_ shown: Shown) -> String {
    let made = SaveAge(Date(timeIntervalSince1970: shown.highlight.createdAt / 1000)).title
    return "\(shown.save.displayTitle) · Highlighted \(made.lowercased())"
  }

  private func another(after id: HighlightID) {
    writing = nil
    // What was being written goes to the one it was for first.
    Task {
      model.revisited(id)
      withAnimation(reducesMotion ? nil : .easeOut(duration: 0.26)) {
        chosen = model.library.highlightToRevisit(after: id)
      }
    }
  }
}

/// A highlighted passage by itself, as it's shown wherever it isn't in its text.
struct Passage: View {
  let words: String
  var style = Font.TextStyle.body
  var lines: Int? = 9
  /// What was searched for, underlined.
  var found: [String] = []

  var body: some View {
    Text(marked).font(.system(style, design: .serif)).lineSpacing(6).lineLimit(lines)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var marked: AttributedString {
    var text = AttributedString(words)
    text.backgroundColor = Color(.passage)
    for word in found {
      var rest = words.startIndex..<words.endIndex
      while let place = words.range(
        of: word, options: [.caseInsensitive, .diacriticInsensitive], range: rest)
      {
        if let place = Range(place, in: text) { text[place].underlineStyle = .single }
        rest = place.upperBound..<words.endIndex
      }
    }
    return text
  }
}

struct CardButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.subheadline).foregroundStyle(Color.accentColor)
      .frame(minHeight: 46).contentShape(.rect)
      .opacity(configuration.isPressed ? 0.5 : 1)
  }
}
