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

/// A post in the same page as a save, on the same ground. Under it there's the site, and to
/// either side that site's other posts, where a save has the Desk's.
struct PostScreen: View {
  let home: HomeReading
  private let feeds: FeedsModel
  @State private var reader: ReaderController
  @State private var step = StepBack()
  @State private var layout = PageLayout()
  @State private var isSlow = false
  /// Swiped to, with something in it the reader asked to be warned of.
  @State private var isCovered = false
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
    (reader.showsActions || alwaysShowsControls || hasNoText || step.isMovingAlong || isCovered)
      && !reader.isSelecting
  }

  var body: some View {
    ReaderStage(
      reader: reader, step: step, save: feeds.library.asSave(post, from: opened.site),
      library: feeds.library, layout: layout, isLifted: isLifted, archive: nil,
      putAway: reader.putControlsAway, desk: others, page: page
    )
    .overlay(alignment: .bottom) { next }
    .ignoresSafeArea()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        Button("Back", systemImage: "chevron.backward") { home.goBack() }
      }
      CloseVideo(reader: reader)
    }
    .animation(reducesMotion ? nil : .easeOut(duration: 0.25), value: isLifted)
    .accessibilityAction(.escape) { home.goBack() }
    .task(id: post.id) { await reader.load() }
    // The rest of the site's, or those around one from the long list.
    .task(id: post.id) {
      if beside.older == nil { _ = await feeds.loadPosts(of: opened.site, more: true) }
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
    let showsNavigation =
      (reader.showsControls || alwaysShowsControls || !reader.isDrawn) && !step.isOut
      && !home.isMoving
    return ReaderPage(
      reader: reader, step: step, home: home, isPaged: reader.settings.layout == .pages,
      isOut: step.isOut || isLifted, isUnderNavigation: !alwaysShowsControls,
      showsNavigation: showsNavigation
    ) {
      layout = $0
      reader.videoHeight = $0.videoHeight
      reader.top = $0.top
    }
    .modifier(
      MediaOverPage(
        reader: reader, layout: layout, isOut: step.isOut, showsNavigation: showsNavigation))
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

  // MARK: The others

  /// The one that's open, between the one after it and the one before.
  private var others: DeskAround {
    let beside = beside
    let pieces = [beside.newer, post, beside.older].compactMap { $0 }.map { post in
      var piece = feeds.library.asSave(post, from: opened.site)
      piece.rkey = post.id
      // Its card says what its page will.
      piece.domain = OpenedPost(post: post, site: opened.site, feeds: feeds).byline
      return piece
    }
    return DeskAround(
      library: feeds.library, open: post.id, pieces: pieces, isOpenOnIt: false, hasRoom: false,
      picture: { _ in nil },
      show: { id in
        if let next = [beside.newer, beside.older].compactMap({ $0 }).first(where: { $0.id == id })
        {
          show(next)
        }
      }, choose: { _ in }, toggle: {}, isOfPosts: true)
  }

  /// At the end of the text, on to the site's next.
  @ViewBuilder private var next: some View {
    if reader.isAtEnd, isLifted, !step.isOut, step.along == 0, !home.isMoving,
      let older = beside.older
    {
      Button {
        step.slide(to: 1) { show(older) }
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

  private func show(_ post: SitePost) {
    let next = OpenedPost(post: post, site: opened.site, feeds: feeds)
    let reader = ReaderController(next)
    // A warning takes the card's place.
    reader.takeOver(showsControls: true, isCovered: post.warning == nil)
    self.reader = reader
    isCovered = post.warning != nil
    home.current = post.id
    feeds.open(post, in: next.site)
    AccessibilityNotification.Announcement(post.title).post()
  }
}

/// Under a lifted post: the site it's from, for the rest there is to do with it, and Save.
struct PostStrip: View {
  let opened: OpenedPost
  let stepBack: () -> Void
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    let isInQueue = opened.feeds.isInQueue(opened.post)
    HStack(spacing: 0) {
      Button(action: stepBack) {
        HStack(spacing: 10) {
          FollowedIcon(site: opened.site).frame(width: 20, height: 20)
          Text(opened.site.title).font(.subheadline.weight(.medium))
          Text(opened.post.published.age).font(.subheadline).foregroundStyle(.secondary)
            .layoutPriority(1)
          Spacer(minLength: 0)
        }
        .lineLimit(1)
        .padding(.horizontal, 12).frame(height: 48).contentShape(.rect)
      }
      .accessibilityLabel("Collections and more")
      .accessibilityValue(opened.site.title)
      .accessibilityHint("Steps back from the page")
      .accessibilityIdentifier("post-strip")
      Button {
        opened.feeds.toggleQueue(opened.post, from: opened.site, prompts)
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
  }
}
