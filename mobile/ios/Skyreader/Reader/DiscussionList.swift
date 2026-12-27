import SkyreaderKit
import SwiftUI

/// What people across the Atmosphere have said about the page, for the ground.
struct DiscussionList: View {
  let discussion: Discussion
  let sides: Double
  let openPage: (URL) -> Void
  @State private var showsAllLinked = false

  private static let few = 5

  var body: some View {
    // Lazy: each has a picture to fetch, and there can be hundreds.
    LazyVStack(alignment: .leading, spacing: 0) {
      if discussion.isReady {
        ForEach(discussion.said) { row($0) }
        if !discussion.linked.isEmpty { linked }
        if !discussion.isLoading, discussion.unlisted > 0,
          !(discussion.said.isEmpty && discussion.linked.isEmpty)
        {
          Text("\(discussion.unlisted)\(discussion.isMore ? "+" : "") more, further back.")
            .foregroundStyle(.secondary).padding(.vertical, 12)
        }
      }
      if discussion.isLoading {
        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
      } else if discussion.hasFailed {
        VStack(alignment: .leading, spacing: 4) {
          Text("Couldn’t reach the Atmosphere just now.").foregroundStyle(.secondary)
          Button {
            discussion.open(retrying: true)
          } label: {
            Text("Try again").foregroundStyle(Color.accentColor)
              .frame(minHeight: 44).contentShape(.rect)
          }
        }
        .padding(.top, 12)
      } else if discussion.said.isEmpty, discussion.linked.isEmpty {
        Text(
          discussion.count ?? 0 > 0
            ? "Nothing readable came back." : "No one has written about this yet."
        )
        .foregroundStyle(.secondary).padding(.vertical, 12)
      }
    }
    .font(.subheadline)
    .padding(.horizontal, sides)
    .onAppear { discussion.open() }
  }

  @ViewBuilder private func row(_ mention: Mention) -> some View {
    if let url = mention.url {
      Button {
        openPage(url)
      } label: {
        MentionRow(mention: mention)
      }
      .accessibilityHint("Opens it on the web")
      .accessibilityIdentifier("mention")
    } else {
      MentionRow(mention: mention).accessibilityElement(children: .combine)
    }
  }

  @ViewBuilder private var linked: some View {
    Text(discussion.said.isEmpty ? "Linked by" : "Also linked by")
      .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
      .padding(.top, 18).padding(.bottom, 4)
      .accessibilityAddTraits(.isHeader)
    let all = discussion.linked
    ForEach(showsAllLinked ? all : Array(all.prefix(Self.few))) { row($0) }
    if !showsAllLinked, all.count > Self.few {
      Button {
        showsAllLinked = true
      } label: {
        Text("\(all.count - Self.few) more").foregroundStyle(Color.accentColor)
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
      }
    }
  }
}

/// How many people there are, in words for a row.
extension Discussion {
  var summary: String? {
    // Someone the reader follows may have, which is only known once it's opened.
    guard let count, count > 0 else { return nil }
    return count == 1 && !isMore ? "1 person linked to it" : "\(tally) people linked to it"
  }

  var tally: String { (count ?? 0).formatted() + (isMore ? "+" : "") }
}

private struct MentionRow: View {
  let mention: Mention

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      Avatar(mention: mention).frame(width: 34, height: 34)
      VStack(alignment: .leading, spacing: 3) {
        Text(mention.name).fontWeight(.semibold).lineLimit(1)
        Text(details).font(.footnote).foregroundStyle(.secondary)
        if let quote = mention.quote {
          Text(quote).font(.system(.subheadline, design: .serif)).lineLimit(6)
            // Or it's cut to one line, with the room for the rest left empty.
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 8).padding(.vertical, 5)
            .background(Color(.passage), in: .rect(cornerRadius: 6))
            .padding(.top, 3)
        }
        if let words = mention.words {
          Text(words).lineLimit(12).padding(.top, 1)
        }
      }
      .multilineTextAlignment(.leading)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 11)
    .contentShape(.rect)
    .overlay(alignment: .top) { Color(.groundLine).frame(height: 1) }
  }

  private var details: String {
    var parts = [
      mention.collections.isEmpty
        ? "\(mention.verb) \(mention.lane.place)"
        : "saved to \(mention.collections.formatted(.list(type: .and))) \(mention.lane.place)"
    ]
    if mention.isFollowed { parts.append("you follow") }
    if let date = mention.date { parts.append(date.age) }
    if mention.likes > 0 {
      parts.append(mention.likes == 1 ? "1 like" : "\(mention.likes.formatted()) likes")
    }
    let line = parts.joined(separator: " · ")
    return line.prefix(1).uppercased() + line.dropFirst()
  }
}

extension Lane {
  fileprivate var place: String {
    switch self {
    case .linkblog: "on a blog"
    case .leaflet: "on Leaflet"
    case .bluesky: "on Bluesky"
    case .margin: "on Margin"
    case .semble: "on Semble"
    }
  }
}
