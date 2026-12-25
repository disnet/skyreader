import SkyreaderKit
import SwiftUI

/// A list of saves, and what can be done to each.
struct SaveList<Row: View, Header: View, Nothing: View>: View {
  let saves: [Save]
  /// The save being read.
  @Binding var opened: [String]
  @ViewBuilder let row: (Save) -> Row
  @ViewBuilder let header: Header
  /// Shown when there are none, and that isn't because the library hasn't come.
  @ViewBuilder let nothing: Nothing

  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    List {
      header
      if let problem = model.problem {
        Text(problem).font(.subheadline).foregroundStyle(.secondary)
      }
      ForEach(saves) { save in
        Button {
          opened = [save.rkey]
        } label: {
          row(save).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
        .listRowSeparator(save.id == saves.first?.id ? .hidden : .automatic, edges: .top)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) { archiveButton(save) }
        .swipeActions(edge: .leading, allowsFullSwipe: true) { shelveButton(save) }
        .contextMenu {
          archiveButton(save)
          shelveButton(save)
          if let url = save.webURL { ShareLink(item: url) }
          Button("Delete", systemImage: "trash", role: .destructive) { prompts.deleting = save }
        }
      }
    }
    .listStyle(.plain)
    .overlay { if saves.isEmpty { emptyState } }
    .refreshable {
      await model.sync()
      Task { await model.fetchForOffline() }
    }
  }

  @ViewBuilder private var emptyState: some View {
    if prompts.loadFailed {
      ContentUnavailableView(
        "Couldn’t open your Library", systemImage: "exclamationmark.triangle",
        description: Text("Your phone may be out of space."))
    } else if !model.isLoaded || (model.isSyncing && !model.hasSynced) {
      ProgressView("Getting your Library…")
    } else if !model.hasSynced {
      ContentUnavailableView(
        "No connection", systemImage: "wifi.slash",
        description: Text("Your Library arrives when you’re back online. Pull down to try again."))
    } else {
      nothing
    }
  }

  private func archiveButton(_ save: Save) -> some View {
    Button(
      save.isArchived ? "Move to Inbox" : "Archive",
      systemImage: save.isArchived ? "tray.and.arrow.up" : "archivebox"
    ) {
      model.perform(.archive(save: save.rkey, !save.isArchived))
    }
    .tint(.accentColor)
  }

  private func shelveButton(_ save: Save) -> some View {
    Button(
      save.shelved ? "Take off Shelf" : "Add to Shelf",
      systemImage: save.shelved ? "books.vertical.fill" : "books.vertical"
    ) {
      model.perform(.shelve(save: save.rkey, !save.shelved))
    }
    .tint(.gray)
  }
}

/// What it's about, where it's from and how long it takes, as the web app's Queue has it.
struct SaveRow: View {
  let save: Save
  /// Says so when it's in the Archive: among search results it could be anywhere.
  var showsWhere = false
  @ScaledMetric(relativeTo: .headline) private var iconSize = 20.0

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      SiteIcon(save: save).frame(width: iconSize, height: iconSize).padding(.top, 1)
      VStack(alignment: .leading, spacing: 3) {
        Text(save.displayTitle).font(.headline).lineLimit(2)
        if let excerpt = save.excerpt {
          Text(excerpt).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }
        SaveDetails(fraction: save.fractionUnderWay, text: details).padding(.top, 1)
      }
      .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }
  }

  private var details: String {
    var parts = [save.byline, save.kindName]
    if save.fractionUnderWay != nil {
      parts.append(save.minutesLeft.map { "\($0) min left" } ?? save.percentRead)
    } else {
      parts.append(save.minutes.map { "\($0) min" })
    }
    if showsWhere, save.isArchived { parts.append("Archived") }
    if save.shelved { parts.append("On Shelf") }
    return parts.compactMap { $0 }.joined(separator: " · ")
  }
}

struct ShelfRow: View {
  let save: Save

  var body: some View {
    HStack(spacing: 14) {
      Cover(save: save)
      VStack(alignment: .leading, spacing: 2) {
        Text(save.displayTitle).font(.headline).lineLimit(2)
        if let byline {
          Text(byline).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
        }
        SaveDetails(fraction: save.fractionUnderWay, text: details).padding(.top, 4)
      }
      .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }
  }

  private var byline: String? {
    let parts = [save.byline, save.kind == .pdf ? save.kindName : nil].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  private var details: String {
    [
      save.fractionUnderWay == nil ? save.minutes.map { "\($0) min" } : save.percentRead,
      save.isArchived ? "Archived" : nil,
    ].compactMap { $0 }.joined(separator: " · ")
  }
}

/// The last line of a row, led by how far through it the reader is.
private struct SaveDetails: View {
  let fraction: Double?
  let text: String

  var body: some View {
    if fraction != nil || !text.isEmpty {
      HStack(spacing: 6) {
        if let fraction {
          Capsule().fill(Color(.systemGray4)).frame(width: 44, height: 3)
            .overlay(alignment: .leading) {
              Capsule().fill(Color.accentColor).frame(width: max(3, 44 * fraction))
            }
            .accessibilityHidden(true)
        }
        Text(text).lineLimit(1)
      }
      .font(.footnote).foregroundStyle(.secondary)
    }
  }
}

extension Save {
  /// How far through, once begun and until it's as good as finished.
  fileprivate var fractionUnderWay: Double? { fractionRead.flatMap { $0 < 0.97 ? $0 : nil } }

  fileprivate var percentRead: String? {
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
