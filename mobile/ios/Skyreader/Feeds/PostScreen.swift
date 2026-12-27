import SkyreaderKit
import SwiftUI
import UIKit

/// A post opened from the Feeds page.
struct OpenedPost {
  let post: SitePost
  let site: Site
  let feeds: FeedsModel

  @MainActor var spot: HomeReading.Spot { .post(site.rkey, post.id) }

  var byline: String {
    let author = post.author.flatMap { $0 == site.title ? nil : $0 }
    return [author, site.title].compactMap { $0 }.joined(separator: " · ")
  }
}

/// A post in the same page as a save. Lifted, there's a strip under it with the site, which goes
/// along that site's posts when it's swiped, and Save.
struct PostScreen: View {
  let home: HomeReading
  private let feeds: FeedsModel
  @State private var reader: ReaderController
  /// Never stepped back: there's nothing on the ground for a post.
  @State private var step = StepBack()
  @State private var layout = PageLayout()
  @State private var isSlow = false
  /// How far the page is to the side, on its way to another.
  @State private var along = 0.0
  @State private var isMovingAlong = false
  /// Swiped to, with something in it the reader asked to be warned of.
  @State private var isCovered = false
  @GestureState private var isSwiping = false
  @State private var afterMenu: (() -> Void)?
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  init(_ opened: OpenedPost, home: HomeReading) {
    self.home = home
    feeds = opened.feeds
    _reader = State(initialValue: ReaderController(opened))
  }

  private var opened: OpenedPost { reader.post! }
  private var post: SitePost { opened.post }

  /// Its place among the site's, as they are by now.
  private var beside: (newer: SitePost?, older: SitePost?) {
    let site = feeds.sites.first { $0.rkey == opened.site.rkey } ?? opened.site
    // Also where one was that has been hidden since.
    let posts = feeds.posts(of: site).filter { $0.id == post.id || !site.hides($0) }
    guard let place = posts.firstIndex(where: { $0.id == post.id }) else { return (nil, nil) }
    return (
      place > 0 ? posts[place - 1] : nil, place + 1 < posts.count ? posts[place + 1] : nil
    )
  }

  private var alwaysShowsControls: Bool { isVoiceOverOn || isSwitchControlOn }
  private var hasNoText: Bool { [.none, .unreachable].contains(reader.text) }
  private var isLifted: Bool {
    (reader.showsActions || alwaysShowsControls || hasNoText || isMovingAlong || isCovered)
      && !reader.isSelecting
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      Color(.ground)
      page.offset(x: along)
      strip
        .frame(height: PageLayout.stripHeight)
        .padding(.horizontal, layout.origin.x + 8)
        .padding(.bottom, layout.bottom)
        .opacity(isLifted ? 1 : 0)
        .allowsHitTesting(isLifted)
        .accessibilityHidden(!isLifted)
      next
    }
    .ignoresSafeArea()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        Button("Back", systemImage: "chevron.backward") { home.goBack() }
      }
    }
    .animation(reducesMotion ? nil : .easeOut(duration: 0.25), value: isLifted)
    .accessibilityAction(.escape) { home.goBack() }
    .task(id: post.id) { await reader.load() }
    // An older one, from the long list.
    .task {
      let posts = feeds.posts(of: opened.site)
      if !posts.contains(where: { $0.id == post.id }) { _ = await feeds.loadPosts(of: opened.site) }
    }
    .task(id: post.id) {
      isSlow = false
      try? await Task.sleep(for: .seconds(0.6))
      if !Task.isCancelled { isSlow = true }
    }
    .onChange(of: home.isClosing) { if home.isClosing { reader.putControlsAway() } }
    .sheet(item: $reader.webPage) { SafariView(url: $0.url).ignoresSafeArea() }
    .alert("Save it to highlight", isPresented: $reader.isAskingToSave) {
      if !feeds.isInQueue(post) {
        Button("Save to Queue") { feeds.toggleQueue(post, from: opened.site, prompts) }
      }
      Button("OK", role: .cancel) {}
    } message: {
      Text("Highlights are kept with what you’ve saved. Open it from your Queue to make them.")
    }
    .alert("Selection too long to highlight", isPresented: $reader.isSelectionTooLong) {}
  }

  // MARK: The page

  private var page: some View {
    ReaderPage(
      reader: reader, step: step, home: home, isPaged: reader.settings.layout == .pages,
      isOut: isLifted, isUnderNavigation: !alwaysShowsControls,
      showsNavigation: (reader.showsControls || alwaysShowsControls || !reader.isDrawn)
        && !home.isMoving
    ) {
      layout = $0
      reader.top = $0.top
    }
    .popover(
      item: $reader.tappedLink,
      attachmentAnchor: .rect(.rect(onScreen(reader.tappedLink?.box ?? .zero)))
    ) { linkMenu($0) }
    .overlay {
      if isCovered, let warning = post.warning {
        ContentUnavailableView {
          Label(post.title, systemImage: "eye.slash")
        } description: {
          Text(warning)
        } actions: {
          Button("Show post") { isCovered = false }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(.page))
      } else if hasNoText {
        noText.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(.page))
      } else if isSlow, !reader.isDrawn {
        ProgressView()
      }
    }
    .overlay(alignment: .bottom) {
      ProgressLine(reader: reader, hem: 0)
        .frame(height: 3).clipShape(.rect(cornerRadius: 1.5))
        .padding(.horizontal, layout.origin.x + 20)
        .padding(.bottom, layout.bottom - 6)
        .opacity(isLifted ? 0 : 1)
        .allowsHitTesting(false)
    }
    .overlay {
      // Drawn over the page, which mustn't change while it's scrolled.
      Ring(card: layout.lifted(by: 1), cornerRadius: layout.cornerRadius)
        .fill(
          Color(.ground).shadow(.inner(color: .black.opacity(0.22), radius: 12, y: 4)),
          style: FillStyle(eoFill: true)
        )
        .opacity(isLifted ? 1 : 0)
        .allowsHitTesting(false).accessibilityHidden(true)
    }
    .background(Color(.page))
  }

  @ViewBuilder private var noText: some View {
    if reader.text == .none {
      ContentUnavailableView {
        Label("No text here", systemImage: "doc.text")
      } description: {
        Text("The site only sent the title.")
      } actions: {
        if let url = post.webURL {
          Button("Open web page", systemImage: "safari") { reader.webPage = WebPage(url: url) }
        }
      }
    } else {
      ContentUnavailableView {
        Label("Couldn’t get the text", systemImage: "wifi.slash")
      } description: {
        Text("Posts you haven’t saved need a connection.")
      } actions: {
        Button("Try again") { Task { await reader.load() } }
      }
    }
  }

  private func onScreen(_ box: CGRect) -> CGRect {
    box.offsetBy(dx: layout.origin.x, dy: layout.origin.y)
  }

  private func linkMenu(_ link: TappedLink) -> some View {
    LinkMenu(
      link: link, library: feeds.library, source: nil, post: post, then: { afterMenu = $0 },
      openPage: { reader.webPage = WebPage(url: $0) }, openSave: { _ in }, sentToDesk: {}
    )
    .presentationCompactAdaptation(.popover)
    .onDisappear {
      afterMenu?()
      afterMenu = nil
    }
  }

  // MARK: Under it

  private var strip: some View {
    let isInQueue = feeds.isInQueue(post)
    return HStack(spacing: 0) {
      HStack(spacing: 10) {
        FollowedIcon(site: opened.site).frame(width: 20, height: 20)
        Text(opened.site.title).font(.subheadline.weight(.medium))
        Text(post.published.age).font(.subheadline).foregroundStyle(.secondary).layoutPriority(1)
        Spacer(minLength: 0)
      }
      .lineLimit(1)
      .padding(.horizontal, 12).frame(height: 48).contentShape(.rect)
      .accessibilityElement(children: .combine)
      .accessibilityActions {
        if let older = beside.older { Button("Next, \(older.title)") { go(1) } }
        if let newer = beside.newer { Button("Before this, \(newer.title)") { go(-1) } }
      }
      .accessibilityIdentifier("post-strip")
      if let url = post.webURL {
        Menu {
          Button("Open web page", systemImage: "safari") { reader.webPage = WebPage(url: url) }
          ShareLink(item: url)
        } label: {
          Image(systemName: "ellipsis").font(.title3.weight(.medium))
            .frame(width: 48, height: 48).contentShape(.rect)
        }
        .accessibilityLabel("More")
      }
      Button {
        feeds.toggleQueue(post, from: opened.site, prompts)
      } label: {
        Label(
          isInQueue ? "Saved" : "Save",
          systemImage: isInQueue ? "tray.full.fill" : "tray.and.arrow.down"
        )
        .font(.subheadline.weight(.semibold))
        .padding(.horizontal, 12).frame(height: 48).contentShape(.rect)
      }
      .accessibilityLabel(isInQueue ? "Take out of Queue" : "Save to Queue")
      .accessibilityIdentifier("save-post")
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .contentShape(.rect)
    .highPriorityGesture(swipe)
    // One cut short doesn't say that it ended.
    .onChange(of: isSwiping) {
      if !isSwiping, !isMovingAlong, along != 0 { withAnimation(.snappy) { along = 0 } }
    }
  }

  /// At the end of the text, on to the site's next.
  @ViewBuilder private var next: some View {
    if reader.isAtEnd, isLifted, !isMovingAlong, !home.isMoving, let older = beside.older {
      Button {
        go(1)
      } label: {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 1) {
            Text("More from \(opened.site.title)").font(.caption).foregroundStyle(.secondary)
            Text(older.title).font(.subheadline.weight(.semibold))
          }
          .lineLimit(1)
          Image(systemName: "chevron.forward").font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 20).frame(minHeight: 52).contentShape(.capsule)
      }
      .buttonStyle(.plain)
      .floats(in: .capsule)
      .padding(.horizontal, layout.origin.x + 28)
      .padding(.bottom, layout.bottom + PageLayout.stripHeight + 14)
      .transition(.opacity)
      .accessibilityIdentifier("next-post")
    }
  }

  private var swipe: some Gesture {
    DragGesture(minimumDistance: 10, coordinateSpace: .global)
      .updating($isSwiping) { _, isSwiping, _ in isSwiping = true }
      .onChanged {
        guard !isMovingAlong else { return }
        let way = $0.translation.width
        // It gives a little where there's no other.
        let hasOne = (way < 0 ? beside.older : beside.newer) != nil
        along = hasOne ? way : way * 0.2
      }
      .onEnded {
        guard !isMovingAlong else { return }
        let end = $0.predictedEndTranslation.width
        if abs(end) > 0.35 * layout.width, abs($0.translation.width) > 20 {
          go(end < 0 ? 1 : -1)
        } else {
          withAnimation(.snappy) { along = 0 }
        }
      }
  }

  /// To the one after it, or before.
  private func go(_ side: Int) {
    guard !isMovingAlong, let post = side > 0 ? beside.older : beside.newer else {
      return withAnimation(.snappy) { along = 0 }
    }
    let next = OpenedPost(post: post, site: opened.site, feeds: feeds)
    if reducesMotion {
      show(next)
      along = 0
      return
    }
    isMovingAlong = true
    let width = layout.width * Double(side)
    withAnimation(.easeIn(duration: 0.18)) {
      along = -width
    } completion: {
      show(next)
      along = width
      withAnimation(.spring(duration: 0.34, bounce: 0)) {
        along = 0
      } completion: {
        isMovingAlong = false
      }
    }
  }

  private func show(_ next: OpenedPost) {
    let reader = ReaderController(next)
    reader.takeOver(showsControls: true)
    self.reader = reader
    isCovered = next.post.warning != nil
    home.current = next.post.id
    feeds.open(next.post, in: next.site)
    AccessibilityNotification.Announcement(next.post.title).post()
  }
}
