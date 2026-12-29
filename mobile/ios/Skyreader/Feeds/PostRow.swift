import SkyreaderKit
import SwiftUI

/// How much room a site has, for one who'd rather not pinch.
struct RoomPicker: View {
  let site: Site
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    Picker(
      "How much to show",
      selection: .init(
        get: { site.room }, set: { feeds.give(site, $0, prompts) })
    ) {
      ForEach(Room.allCases, id: \.self) { Label($0.name, systemImage: $0.symbol).tag($0) }
    }
  }
}

/// The same as four buttons, side by side.
struct RoomControl: View {
  let site: Site
  /// With their names.
  var isLarge = false
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if typeSize.isAccessibilitySize {
      Menu(site.room.name) { RoomPicker(site: site) }
        .accessibilityLabel("How much of \(site.title) to show, \(site.room.name)")
    } else {
      HStack(spacing: 0) {
        ForEach(Room.allCases, id: \.self) { choice($0) }
      }
      .padding(2)
      .background(Color(.tertiarySystemFill), in: .rect(cornerRadius: isLarge ? 14 : 11))
      .accessibilityElement(children: .contain)
      .accessibilityLabel("How much of \(site.title) to show")
    }
  }

  private func choice(_ room: Room) -> some View {
    let isChosen = site.room == room
    return Button {
      if !isChosen { feeds.give(site, room, prompts) }
    } label: {
      VStack(spacing: 5) {
        Image(systemName: room.symbol).font(isLarge ? .body : .footnote).frame(height: 18)
        if isLarge { Text(room.name).font(.caption) }
      }
      .foregroundStyle(isChosen ? Color.accentColor : Color(.secondaryLabel))
      .frame(maxWidth: isLarge ? .infinity : nil)
      .frame(width: isLarge ? nil : 36, height: isLarge ? 58 : 44)
      .background {
        if isChosen {
          RoundedRectangle(cornerRadius: isLarge ? 12 : 9)
            .fill(Color(.secondarySystemGroupedBackground))
            .shadow(color: .black.opacity(0.15), radius: 1.5, y: 1)
        }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(room.name)
    .accessibilityAddTraits(isChosen ? .isSelected : [])
  }
}

extension Room {
  var name: String {
    switch self {
    case .none: "None"
    case .line: "A line"
    case .some: "Some"
    case .lots: "Lots"
    }
  }

  /// What it shows, in words, as the web says it (`ROOM_MEANINGS`). None is off the long list
  /// too here, so there's no other list to point to.
  var meaning: String {
    switch self {
    case .none: "Nothing. You still follow it, and its posts are on this page."
    case .line: "Its newest title."
    case .some: "Its three newest titles."
    case .lots: "Its newest post with its picture and opening lines, then two more titles."
    }
  }

  var symbol: String {
    switch self {
    case .none: "circle.slash"
    case .line: "minus"
    case .some: "line.3.horizontal"
    case .lots: "text.below.photo"
    }
  }
}

/// What can be done with a site, from its card or from one of its posts.
struct SiteMenu: View {
  let site: Site
  @Environment(FeedsPlace.self) private var place

  var body: some View {
    RoomPicker(site: site)
    Button("All its posts", systemImage: "list.bullet") { place.open(site) }
    if site.rules.count < SiteRule.most {
      Button("Hide some posts…", systemImage: "eye.slash") { place.hiding = site }
    }
  }
}

/// That menu's button, at the end of a row, its dots as far in as the row's words.
struct SiteMenuButton: View {
  let site: Site

  var body: some View {
    Menu {
      SiteMenu(site: site)
    } label: {
      Image(systemName: "ellipsis").foregroundStyle(Color(.secondaryLabel))
        .frame(width: 44, height: 40).contentShape(.rect)
    }
    .accessibilityLabel("More for \(site.title)")
    .padding(.trailing, -10)
  }
}

struct PostRow: View {
  enum Look {
    /// Of a site with one line on the page.
    case line
    case plain
    /// With its picture and first lines.
    case large
    /// In the one long list, with its site's name.
    case listed
  }

  let post: SitePost
  let site: Site
  let home: HomeReading
  let look: Look
  var isPinched = false
  @ScaledMetric(relativeTo: .footnote) private var iconSize = 20.0
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryPrompts.self) private var prompts

  private var isLarge: Bool { look == .large }
  private var saysSite: Bool { look == .line || look == .listed }

  var body: some View {
    let isInQueue = feeds.isInQueue(post)
    HStack(spacing: 0) {
      Button {
        guard !isPinched else { return }
        let opened = OpenedPost(post: post, site: site, feeds: feeds)
        home.open(opened)
        feeds.open(post, in: site)
      } label: {
        label(isInQueue)
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityValue(feeds.isNew(post) ? "New" : post.read ? "Opened" : "")
      .accessibilityIdentifier("post")
      // The row is all there is of its site.
      if look == .line { SiteMenuButton(site: site) }
    }
    .spot(.post(site.rkey, post.id), in: home)
    .swipeActions(edge: .leading, allowsFullSwipe: true) { queueButton(isInQueue) }
    .swipeActions(edge: .trailing, allowsFullSwipe: true) { hideButton }
    .contextMenu {
      queueButton(isInQueue)
      hideButton
      if let url = post.webURL { ShareLink(item: url) }
      Menu(site.title, systemImage: "newspaper") { SiteMenu(site: site) }
    } preview: {
      Peek(post: post, site: site)
    }
  }

  private func label(_ isInQueue: Bool) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if isLarge, post.warning == nil, let url = post.image.flatMap(URL.init) {
        PostPicture(url: url)
      }
      HStack(alignment: .firstTextBaseline, spacing: 9) {
        if saysSite {
          FollowedIcon(site: site).frame(width: iconSize, height: iconSize)
            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(post.title)
            .accessibilityLabel(saysSite ? "\(site.title), \(post.title)" : post.title)
            .font(isLarge ? .headline : .body)
            .fontWeight(feeds.isNew(post) ? .semibold : isLarge ? .medium : .regular)
            .foregroundStyle(post.read ? .secondary : .primary)
            .lineLimit(look == .line ? 1 : isLarge ? 3 : 2)
          if look == .listed {
            Text(site.title).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
              .accessibilityHidden(true)
          }
        }
        Spacer(minLength: 0)
        if isInQueue {
          Image(systemName: "tray.full").font(.footnote).foregroundStyle(Color.accentColor)
            .accessibilityLabel("In your Queue")
        } else if feeds.isArchived(post) {
          Image(systemName: "archivebox").font(.footnote).foregroundStyle(.secondary)
            .accessibilityLabel("Archived")
        }
        Text(post.published.age).font(.footnote).foregroundStyle(.secondary)
          .accessibilityLabel(Text(post.published, format: .relative(presentation: .named)))
      }
      if let warning = post.warning {
        Text(warning).font(.footnote).foregroundStyle(.secondary)
      } else if isLarge, !post.excerpt.isEmpty {
        Text(post.excerpt).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
      }
    }
    .padding(.vertical, look == .line ? 12 : 9)
  }

  private func queueButton(_ isInQueue: Bool) -> some View {
    Button(
      isInQueue ? "Take out of Queue" : "Save to Queue",
      systemImage: isInQueue ? "tray.and.arrow.up" : "tray.and.arrow.down"
    ) {
      feeds.toggleQueue(post, from: site, prompts)
    }
    .tint(.accentColor)
  }

  private var hideButton: some View {
    Button("Hide", systemImage: "eye.slash") {
      feeds.hide(post, in: site, prompts)
    }
    .tint(.gray)
  }
}

/// A post held: its first lines.
private struct Peek: View {
  let post: SitePost
  let site: Site

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(site.title).font(.footnote).foregroundStyle(.secondary)
      Text(post.title).font(.headline)
      if let text = post.warning ?? (post.excerpt.isEmpty ? nil : post.excerpt) {
        Text(text).font(.subheadline).foregroundStyle(.secondary)
      }
    }
    .padding(18).frame(width: 320, alignment: .leading)
  }
}

extension FeedsModel {
  /// Into the Queue or out of it, with a way to undo that.
  func toggleQueue(_ post: SitePost, from site: Site, _ prompts: LibraryPrompts) {
    if isInQueue(post) {
      let undo = takeOut(post, from: site)
      prompts.done = Done("Out of your Queue") { undo() }
    } else if let undo = save(post, from: site) {
      prompts.done = Done("In your Queue") { undo() }
    } else {
      library.refusal = "Your phone couldn’t store that. It may be out of space."
    }
  }
}

extension FeedsModel {
  /// With a way to undo it, and to hide the site's others that start like it.
  func hide(_ post: SitePost, in site: Site, _ prompts: LibraryPrompts) {
    let opening = (sites.first { $0.rkey == site.rkey } ?? site).opening(sharedBy: post)
    withAnimation(.snappy) { hide(post, in: site) }
    var done = Done("Hidden") { [self] in
      withAnimation(.snappy) { hide(post, false, in: site) }
    }
    if let opening {
      done.more = .init(title: "Hide every “\(opening.dropLast())”") { [self] in
        let undo = withAnimation(.snappy) { hideAll(like: post, opening, in: site) }
        prompts.done = Done("Hidden, and any that come") { withAnimation(.snappy) { undo() } }
      }
    }
    prompts.done = done
  }

  /// Off the page altogether, there's a way to undo it.
  func give(_ site: Site, _ room: Room, _ prompts: LibraryPrompts) {
    let before = site.room
    withAnimation(.snappy) { give(site, room) }
    guard room == .none, before != .none else { return }
    prompts.done = Done("\(site.title) isn’t shown in Feeds now") { [self] in
      withAnimation(.snappy) { give(site, before) }
    }
  }
}

extension Date {
  /// In as little room as there is: "5m", "3h", "2d", and then the day.
  var age: String {
    let minutes = max(0, Int(-timeIntervalSinceNow / 60))
    if minutes < 60 { return "\(max(1, minutes))m" }
    if minutes < 24 * 60 { return "\(minutes / 60)h" }
    if minutes < 7 * 24 * 60 { return "\(minutes / (24 * 60))d" }
    let isThisYear = Calendar.current.isDate(self, equalTo: .now, toGranularity: .year)
    return formatted(
      isThisYear ? .dateTime.month(.abbreviated).day() : .dateTime.month(.abbreviated).year())
  }
}
