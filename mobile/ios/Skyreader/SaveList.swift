import SkyreaderKit
import SwiftUI

/// A list of saves, each a card, and what can be done to it.
struct SaveList<Card: View, Nothing: View>: View {
  let saves: [Save]
  /// Divided by when each was saved.
  var showsAges = false
  /// `saves` are newest first all the same.
  var isOldestFirst = false
  /// For a list the reader can narrow, and pick from. `saves` are already narrowed by it.
  var picking: Binding<Picking>?
  /// Said above them.
  var note: String?
  /// Said under them.
  var footnote: String?
  /// For the Queue, whose foot says where what's done with has gone.
  var showDone: (() -> Void)?
  /// For the Shelf: which part of it is shown, and how many are in each.
  var part: Binding<ShelfPart>?
  var counts: [ShelfPart: Int] = [:]
  /// Of what's kept by hand, which can be taken out of there.
  var isKept = false
  let open: (Save) -> Void
  @ViewBuilder let card: (Save) -> Card
  /// Shown when there are none, and that isn't because the library hasn't come.
  @ViewBuilder let nothing: Nothing

  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  /// Read so that the ages are worked out again when the reader comes back another day.
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    let _ = scenePhase
    List {
      if let problem = model.problem {
        Text(problem).font(.subheadline).foregroundStyle(Color(.groundDim))
          .listRowBackground(Color.clear)
      }
      if let note {
        Text(note).font(.subheadline).foregroundStyle(Color(.groundDim)).lineLimit(isKept ? nil : 3)
          .listRowBackground(Color.clear)
      }
      if let part {
        Picker("Show", selection: part) {
          Text("All \(counts[.all] ?? 0)").tag(ShelfPart.all)
          Text("To read \(counts[.toRead] ?? 0)").tag(ShelfPart.toRead)
          Text("Done \(counts[.done] ?? 0)").tag(ShelfPart.done)
        }
        .pickerStyle(.segmented)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
      }
      if let tags = picking?.wrappedValue.tags, !tags.isEmpty {
        HStack {
          Text("Tagged \(tags.sorted().map { "“\($0)”" }.formatted(.list(type: .or)))")
            .foregroundStyle(Color(.groundDim))
          Spacer()
          Button("Clear") { picking?.wrappedValue.tags = [] }
            .buttonStyle(.plain).foregroundStyle(Color.accentColor)
            .accessibilityLabel("Clear the tag filter")
        }
        .font(.subheadline)
        .listRowBackground(Color.clear)
      }
      ForEach(groups) { group in
        Section {
          ForEach(group.saves) { row($0) }
        } header: {
          if let age = group.id {
            Text(age.title).font(.subheadline.weight(.semibold))
              .foregroundStyle(Color(.groundDim))
              .textCase(nil)
          }
        }
      }
      if let footnote, !saves.isEmpty {
        Text(footnote).font(.footnote).foregroundStyle(Color(.groundDim))
          .listRowBackground(Color.clear)
      }
      if let showDone, !saves.isEmpty {
        Button(action: showDone) {
          let shelf = Text("on your Shelf").foregroundStyle(Color.accentColor)
          Text("What you’re done with is \(shelf).")
            .font(.footnote).foregroundStyle(Color(.groundDim))
            .frame(maxWidth: .infinity).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("show-done")
        .listRowBackground(Color.clear)
      }
    }
    // With space between them, each row is a card of its own.
    .listStyle(.insetGrouped)
    .onGround()
    .listRowSpacing(10)
    .listSectionSpacing(.compact)
    .contentMargins(.top, 8, for: .scrollContent)
    .overlay {
      if saves.isEmpty {
        WhyEmpty {
          if picking?.wrappedValue.tags.isEmpty == false {
            ContentUnavailableView {
              Label("Nothing here with that tag", systemImage: "tag")
            } actions: {
              Button("Show everything") { picking?.wrappedValue.tags = [] }
            }
          } else {
            nothing
          }
        }
      }
    }
    .refreshes(model)
  }

  private var groups: [SaveGroup] {
    let groups = showsAges ? saves.groupedByAge() : [SaveGroup(id: nil, saves: saves)]
    return isOldestFirst ? groups.oldestFirst : groups
  }

  private func row(_ save: Save) -> some View {
    let picked = picking?.wrappedValue.picked
    let isPicked = picked?.contains(save.rkey) == true
    return Button {
      if picked == nil { open(save) } else { picking?.wrappedValue.toggle(save) }
    } label: {
      HStack(spacing: 14) {
        if picked != nil {
          Image(systemName: isPicked ? "checkmark.circle.fill" : "circle").font(.title2)
            .foregroundStyle(isPicked ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.tertiary))
            .accessibilityHidden(true)
        }
        card(save).frame(maxWidth: .infinity, alignment: .leading)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isPicked ? .isSelected : [])
    .listRowInsets(EdgeInsets(top: 16, leading: 16, bottom: 16, trailing: 16))
    .listRowBackground(CardGround(fraction: save.fractionUnderWay))
    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
      if picked == nil { doneButton(save) }
    }
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if picked == nil { if isKept { letGoButton(save) } else { collectButton(save) } }
    }
    .contextMenu {
      if picked == nil {
        doneButton(save)
        collectButton(save)
        if isKept { letGoButton(save) }
        if let picking {
          Button("Select", systemImage: "checkmark.circle") {
            picking.wrappedValue.picked = [save.rkey]
          }
        }
        if let url = save.webURL { ShareLink(item: url) }
        Button("Delete", systemImage: "trash", role: .destructive) {
          prompts.askToDelete(save, in: model)
        }
      }
    }
  }

  private func doneButton(_ save: Save) -> some View {
    Button(
      save.isArchived ? "Put back in the Queue" : "Done",
      systemImage: save.isArchived ? "tray.and.arrow.up" : "checkmark"
    ) {
      // On the Shelf, it's seen where it is.
      prompts.setDone(save, !save.isArchived, in: model, offersShelf: part == nil)
    }
    .tint(.accentColor)
  }

  private func collectButton(_ save: Save) -> some View {
    Button("Add to collection", systemImage: "folder.badge.plus") {
      prompts.filing = Filing(kind: .collections, rkeys: [save.rkey])
    }
    .tint(.gray)
  }

  private func letGoButton(_ save: Save) -> some View {
    Button("Take out of Kept", systemImage: "folder.badge.minus") {
      model.perform(.shelve(save: save.rkey, false))
      let model = model
      prompts.done = Done("Out of Kept") { model.perform(.shelve(save: save.rkey, true)) }
    }
    .tint(.gray)
  }
}

/// Said where there are no saves: the library hasn't come, or else there's `nothing`.
struct WhyEmpty<Nothing: View>: View {
  @ViewBuilder let nothing: Nothing
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    if prompts.loadFailed {
      ContentUnavailableView(
        "Couldn’t open what you’ve saved", systemImage: "exclamationmark.triangle",
        description: Text("Your phone may be out of space."))
    } else if !model.isLoaded || (model.isSyncing && !model.hasSynced) {
      ProgressView("Getting what you’ve saved…")
    } else if !model.hasSynced {
      ContentUnavailableView(
        "No connection", systemImage: "wifi.slash",
        description: Text(
          "What you’ve saved arrives when you’re back online. Pull down to try again."))
    } else {
      nothing
    }
  }
}

extension View {
  /// Pulled down, it asks for what's new.
  func refreshes(_ model: LibraryModel) -> some View {
    refreshable {
      await model.sync()
      Task { await model.fetchForOffline() }
    }
  }
}

/// What's under a card: along its bottom edge, how far through it the reader is.
struct CardGround: View {
  let fraction: Double?

  var body: some View {
    Color(.chip)
      .overlay(alignment: .bottom) { ReadLine(fraction: fraction) }
      .accessibilityHidden(true)
  }
}

/// How far through something the reader is. Nothing until they've begun.
struct ReadLine: View {
  let fraction: Double?
  /// About as far as the card's corners reach in, so that a page or two read still shows.
  private let corner = 24.0

  var body: some View {
    if let fraction {
      GeometryReader { card in
        Color.accentColor
          .frame(width: corner + max(0, card.size.width - 2 * corner) * fraction)
      }
      .background(Color(.systemFill))
      .frame(height: 4)
      .accessibilityHidden(true)
    }
  }
}

/// A save in a list: its title, where it's from, how long it takes, and its picture if it has one.
struct SaveCard: View {
  let save: Save
  /// Shown where the list itself doesn't.
  var saysDone = false
  var saysHighlights = false
  @Environment(\.dynamicTypeSize) private var typeSize
  @ScaledMetric(relativeTo: .footnote) private var iconSize = 18.0

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(alignment: .leading, spacing: 10) {
        Text(save.displayTitle).font(.headline).lineLimit(3)
        Spacer(minLength: 0)
        HStack(spacing: 8) {
          SiteIcon(save: save).frame(width: iconSize, height: iconSize)
          if typeSize.isAccessibilitySize {
            Text([source, time].compactMap { $0 }.joined(separator: " · ")).lineLimit(2)
              .accessibilityLabel([source, spokenTime].compactMap { $0 }.joined(separator: ", "))
          } else {
            // A long name is cut short before the time is.
            HStack(spacing: 0) {
              if let source { Text(source).lineLimit(1) }
              if let time {
                Text(source == nil ? time : " · " + time).lineLimit(1).layoutPriority(1)
                  .accessibilityLabel(spokenTime ?? time)
              }
            }
          }
          if saysDone, save.isArchived {
            Image(systemName: "checkmark").accessibilityLabel("Done")
          }
          if saysHighlights, !save.highlights.isEmpty {
            let count = save.highlights.count
            Text(count, format: .number).fontWeight(.semibold).foregroundStyle(Color(.note))
              .padding(.horizontal, 7).padding(.vertical, 1)
              .background(Color(.passage), in: .rect(cornerRadius: 5))
              .accessibilityLabel(count == 1 ? "1 highlight" : "\(count) highlights")
          }
        }
        .font(.footnote).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      // Text that large needs the room.
      if !typeSize.isAccessibilitySize { Cover(save: save) }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private var source: String? {
    let parts = [save.byline, save.kindName].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  private var time: String? { save.time }

  private var spokenTime: String? { save.spokenTime }
}

extension Save {
  /// In whole words, to be read out.
  static func spokenDuration(minutes: Int) -> String {
    Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide))
  }

  /// How long it takes, or once it's begun, what's left.
  var time: String? { time(Save.duration) }

  var spokenTime: String? { time(Save.spokenDuration) }

  private func time(_ words: (Int) -> String) -> String? {
    fractionUnderWay == nil
      ? minutes.map(words) : minutesLeft.map { words($0) + " left" } ?? percentRead
  }

  private var percentRead: String? {
    fractionRead.map { "\($0.formatted(.percent.precision(.fractionLength(0)))) read" }
  }

  fileprivate var kindName: String? {
    switch kind {
    case .article: nil
    case .pdf: "PDF"
    case .book: "Book"
    }
  }
}
