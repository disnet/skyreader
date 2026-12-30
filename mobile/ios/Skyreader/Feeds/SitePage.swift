import SkyreaderKit
import SwiftUI

/// One site: its room, what's hidden, and all it has posted, hidden or not.
struct SitePage: View {
  /// As it was then, for while the page goes once it's not followed any more.
  let opened: Site
  @Environment(HomeReading.self) private var home
  @Environment(FeedsModel.self) private var feeds
  @Environment(FeedsPlace.self) private var place
  @Environment(LibraryPrompts.self) private var prompts
  @State private var isLoading = false
  @State private var isStuck = false

  private var site: Site { feeds.sites.first { $0.rkey == opened.rkey } ?? opened }

  var body: some View {
    let site = site
    List {
      about(site)
      Section {
        RoomControl(site: site, isLarge: true)
          .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
          .listRowBackground(Color(.chip))
      } header: {
        Text("How much to show in Feeds")
      } footer: {
        Text(site.room.meaning)
      }
      Section("Hidden posts") { rules(site).listRowBackground(Color(.chip)) }
      Section("Posts") { posts(site).listRowBackground(Color(.chip)) }
      Section {
        Button("Unfollow", role: .destructive) { unfollow(site) }
          .frame(maxWidth: .infinity)
          .listRowBackground(Color(.chip))
      }
    }
    .listStyle(.insetGrouped)
    .onGround()
    .navigationBarTitleDisplayMode(.inline)
    .task { await load() }
    .refreshable {
      await feeds.refresh()
      await load()
    }
  }

  private func about(_ site: Site) -> some View {
    Section {
      HStack(spacing: 14) {
        FollowedIcon(site: site).frame(width: 48, height: 48).clipShape(.rect(cornerRadius: 12))
        VStack(alignment: .leading, spacing: 2) {
          Text(site.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
          if let url = site.siteUrl.flatMap(URL.init(string:)), let host = url.host,
            ["http", "https"].contains(url.scheme)
          {
            Link(host.replacing(/^www\./, with: ""), destination: url).font(.subheadline)
          }
        }
      }
      .listRowBackground(Color.clear)
      .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
    }
  }

  @ViewBuilder private func rules(_ site: Site) -> some View {
    ForEach(site.rules, id: \.self) { rule in
      HStack {
        Text(rule.name)
        Spacer(minLength: 0)
        Button {
          let undo = withAnimation(.snappy) { feeds.remove(rule, from: site) }
          prompts.done = Done("Showing them again") { withAnimation(.snappy) { undo() } }
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
            .frame(width: 44, height: 36).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop hiding: \(rule.name)")
        .padding(.trailing, -10)
      }
    }
    if site.rules.count < SiteRule.most {
      Button(site.rules.isEmpty ? "Hide some posts…" : "Hide some more…") { place.hiding = site }
    }
  }

  @ViewBuilder private func posts(_ site: Site) -> some View {
    ForEach(feeds.posts(of: site)) { post in
      Group {
        if let reason = site.reason(toHide: post) {
          HiddenPost(post: post, reason: reason) {
            withAnimation(.snappy) { feeds.hide(post, false, in: site) }
          }
        } else {
          PostRow(post: post, site: site, home: home, look: .plain)
        }
      }
      .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
    }
    if isLoading {
      ProgressView().frame(maxWidth: .infinity)
    } else if isStuck {
      Button("Couldn’t get the rest. Try again") {
        Task { await load(more: true) }
      }
    } else if feeds.hasMorePosts(of: site) {
      Button("Older posts") { Task { await load(more: true) } }
    }
  }

  private func load(more: Bool = false) async {
    guard !isLoading else { return }
    isLoading = true
    isStuck = false
    let isThere = await feeds.loadPosts(of: opened, more: more)
    if !Task.isCancelled { isStuck = !isThere }
    isLoading = false
  }

  private func unfollow(_ site: Site) {
    place.path = []
    let undo = withAnimation(.snappy) { feeds.unfollow(site) }
    prompts.done = Done("Unfollowed \(site.title)") { withAnimation(.snappy) { undo() } }
  }
}

/// A post that isn't on the page, and why.
private struct HiddenPost: View {
  let post: SitePost
  let reason: Site.Reason
  let show: () -> Void

  var body: some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 3) {
        Text(post.title).strikethrough().lineLimit(2)
        Label(why, systemImage: "eye.slash").font(.footnote)
      }
      .foregroundStyle(.secondary)
      .accessibilityElement(children: .combine)
      Spacer(minLength: 0)
      if reason == .byHand {
        Button("Show", action: show).buttonStyle(.borderless)
          .frame(minHeight: 44)
          .accessibilityLabel("Show \(post.title)")
      }
    }
    .padding(.vertical, 9)
    .accessibilityIdentifier("hidden-post")
  }

  private var why: String {
    switch reason {
    case .byHand: "You hid this one"
    case .rule(let rule): rule.name
    }
  }
}

extension SiteRule {
  var name: String {
    switch self {
    case .title(let words): "Title has “\(words)”"
    case .under(let count): "Under \(count.formatted()) words"
    }
  }
}
