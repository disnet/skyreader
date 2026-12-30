import SkyreaderKit
import SwiftUI

/// The last month's posts of all the sites on the page, by time.
struct LongList: View {
  let folder: String?
  let home: HomeReading
  @Environment(FeedsModel.self) private var feeds
  @State private var isStuck = false

  var body: some View {
    let posts = feeds.longList?.folder == folder ? feeds.longListPosts : []
    let marker = feeds.visit.marker ?? 0
    // Where the last visit ended, unless that's before any of them, or after all.
    let line = posts.firstIndex { $0.post.publishedAt <= marker }.flatMap { $0 > 0 ? $0 : nil }
    List {
      if !posts.isEmpty {
        Section { rows(posts[..<(line ?? posts.count)]) }
        if let line {
          Section {
            rows(posts[line...])
          } header: {
            Text(feeds.visit.line() ?? "").font(.subheadline.weight(.semibold))
              .foregroundStyle(Color(.groundDim))
              .textCase(nil)
          }
        }
      }
      end.frame(maxWidth: .infinity).listRowBackground(Color.clear)
    }
    .listStyle(.insetGrouped)
    .onGround()
    .contentMargins(.top, 8, for: .scrollContent)
    .task(id: onPage) { await load() }
    // Which has it load again too.
    .refreshable { await feeds.refresh() }
  }

  private func rows(_ posts: ArraySlice<FeedsModel.ListedPost>) -> some View {
    ForEach(posts) { row in
      PostRow(post: row.post, site: row.site, home: home, look: .listed)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowBackground(Color(.chip))
    }
  }

  @ViewBuilder private var end: some View {
    if isStuck {
      Button("Couldn’t get the rest. Try again") { Task { await load(more: hasMore) } }
        .font(.footnote)
    } else if hasMore {
      ProgressView().task(id: feeds.longList?.next) { await load(more: true) }
    } else if feeds.longList?.isPartial != false {
      ProgressView()
    } else {
      Text("That’s all of the last month.").font(.footnote).foregroundStyle(Color(.groundDim))
    }
  }

  /// It's asked for again with the sites, and when one comes onto the page.
  private var onPage: [String] {
    [folder ?? "", feeds.fetchedAt?.description ?? ""]
      + feeds.sites.filter { $0.room != .none }.map(\.rkey).sorted()
  }

  private var hasMore: Bool { feeds.longList?.next != nil }

  private func load(more: Bool = false) async {
    isStuck = false
    let isThere = await feeds.loadLongList(in: folder, more: more)
    if !Task.isCancelled { isStuck = !isThere }
  }
}
