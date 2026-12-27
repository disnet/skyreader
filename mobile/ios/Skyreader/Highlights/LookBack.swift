import SkyreaderKit
import SwiftUI

/// Up to five highlights the reader hasn't seen in a while, a card at a time, by the rules of the
/// web app's review. How many that deals is set there, and the phone doesn't know it.
struct LookBack: View {
  private enum Stop: Hashable {
    case card(HighlightID)
    case end
  }

  @Environment(LibraryModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  /// Dealt once: seeing one doesn't bring another in its place.
  @State private var dealt: [HighlightID] = []
  @State private var stop: Stop?
  /// Where it last came to rest. Under a finger, `stop` can still go back.
  @State private var rested: Stop?

  private var stops: [Stop] {
    dealt.filter { model.library.highlight($0) != nil }.map(Stop.card) + [.end]
  }

  var body: some View {
    let stops = stops
    VStack(spacing: 14) {
      ScrollView(.horizontal) {
        HStack(spacing: 12) {
          ForEach(stops, id: \.self) { stop in
            face(stop)
              .frame(maxHeight: .infinity)
              .containerRelativeFrame(.horizontal)
              .background(
                Color(.secondarySystemGroupedBackground),
                in: .rect(cornerRadius: 26, style: .continuous))
          }
        }
        .scrollTargetLayout()
      }
      .scrollTargetBehavior(.viewAligned(limitBehavior: .always))
      .scrollPosition(id: $stop)
      .contentMargins(.horizontal, 24, for: .scrollContent)
      .scrollIndicators(.hidden)
      dots(stops)
    }
    .padding(.vertical, 12)
    .background {
      LinearGradient(
        colors: [Color(.ground), Color(.systemGroupedBackground)], startPoint: .top,
        endPoint: .bottom
      )
      .ignoresSafeArea()
    }
    .navigationTitle("Look back")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .onAppear {
      guard dealt.isEmpty else { return }
      dealt = model.library.highlightsToLookBackOn()
      stop = dealt.first.map(Stop.card)
      rested = stop
    }
    .task(id: stop) {
      try? await Task.sleep(for: .seconds(0.5))
      if !Task.isCancelled { rest() }
    }
    .onDisappear(perform: rest)
  }

  @ViewBuilder private func face(_ stop: Stop) -> some View {
    switch stop {
    case .card(let id):
      if let highlight = model.library.highlight(id) { LookBackCard(highlight: highlight) }
    case .end:
      VStack(spacing: 18) {
        Text("That’s all for now").font(.title2.bold()).multilineTextAlignment(.center)
        Button("Done") { dismiss() }.buttonStyle(.bordered).controlSize(.large)
          .accessibilityIdentifier("look-back-done")
      }
      .padding(22)
    }
  }

  private func dots(_ stops: [Stop]) -> some View {
    HStack(spacing: 7) {
      ForEach(stops, id: \.self) {
        Circle().fill(.secondary).opacity($0 == stop ? 1 : 0.35).frame(width: 7, height: 7)
      }
    }
    .accessibilityHidden(true)
  }

  /// Those gone on from have been seen, on every device.
  private func rest() {
    let stops = stops
    let old = rested
    rested = stop
    guard let old, let new = stop, let first = stops.firstIndex(of: old),
      let last = stops.firstIndex(of: new), first < last
    else { return }
    for case .card(let id) in stops[first..<last] { model.revisited(id) }
  }
}

private struct LookBackCard: View {
  let highlight: KeptHighlight
  @Environment(LibraryModel.self) private var model
  @Environment(HomeReading.self) private var home
  @State private var isWriting = false
  @FocusState private var writing: String?

  var body: some View {
    VStack(spacing: 0) {
      GeometryReader { card in
        ScrollView {
          words.padding(22).frame(minHeight: card.size.height)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
      }
      Divider().padding(.horizontal, 22)
      ViewThatFits(in: .horizontal) {
        HStack {
          noteButton
          Spacer()
          pinButton
          Spacer()
          paceMenu
        }
        VStack(alignment: .leading, spacing: 0) {
          noteButton
          pinButton
          paceMenu
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .buttonStyle(CardButton())
      .padding(.horizontal, 22).padding(.vertical, 4)
    }
    .spot(.listed(highlight.id, .lookBack), in: home)
    .onChange(of: writing) { if writing == nil { isWriting = false } }
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 12) {
      let passage = Passage(words: highlight.words, style: .title2, lines: nil)
      Button {
        writing = nil
        home.look(at: highlight.id, passage: passage, in: .lookBack)
      } label: {
        passage.spot(.listedWords(highlight.id, .lookBack), in: home).contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityHint("Opens the text around it")
      .accessibilityIdentifier("look-back-highlight")
      if isWriting || highlight.note != nil {
        NoteField(highlight: ReaderHighlight(highlight), writing: $writing) {
          model.setNote($0, on: highlight.id)
        }
      }
      Text(source).font(.footnote).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var source: String {
    let made = SaveAge(Date(timeIntervalSince1970: highlight.createdAt / 1000)).title
    let title = model.library.saves[highlight.id.save]?.displayTitle ?? ""
    return "\(title) · Highlighted \(made.lowercased())"
  }

  private var noteButton: some View {
    Button(writing != nil ? "Done" : highlight.note != nil ? "Edit note" : "Write a note") {
      if writing != nil {
        writing = nil
        return
      }
      isWriting = true
      // Once the field is there.
      Task { writing = highlight.id.id }
    }
    .accessibilityIdentifier("look-back-note")
  }

  private var pinButton: some View {
    let isPinned = highlight.pinnedAt != nil
    return Button(isPinned ? "Unpin" : "Pin") { model.pin(highlight.id, !isPinned) }
  }

  private var paceMenu: some View {
    Menu {
      Picker(
        "See again",
        selection: .init(get: { highlight.pace }, set: { model.setPace($0, of: highlight.id) })
      ) {
        ForEach(ReviewPace.allCases, id: \.self) { Text($0.title) }
      }
    } label: {
      Text(highlight.pace == .later ? "See again…" : highlight.pace.title)
        .font(.subheadline).foregroundStyle(Color.accentColor)
        .frame(minHeight: 46).contentShape(.rect)
    }
    .accessibilityLabel("See again").accessibilityValue(Text(highlight.pace.title))
  }
}

extension ReviewPace {
  fileprivate var title: LocalizedStringKey {
    switch self {
    case .soon: "Soon"
    case .later: "Later"
    case .someday: "Someday"
    case .never: "Never"
    }
  }
}
