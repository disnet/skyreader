import SkyreaderKit
import SwiftUI

/// The page folded down to its sites by name, with how much room each has. The one place where
/// those with none still are.
struct SiteNames: View {
  let sites: [Site]
  @Environment(FeedsModel.self) private var feeds
  @Environment(FeedsPlace.self) private var place

  var body: some View {
    List {
      Section {
        ForEach(sites.byName) { site in
          HStack(spacing: 8) {
            Button {
              place.open(site)
            } label: {
              name(site)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("site")
            RoomControl(site: site)
          }
          .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 10))
          .listRowBackground(Color(.chip))
        }
      } header: {
        // In the order of the buttons, which have no names here.
        Text(
          """
          How much of each one to show in Feeds: nothing, its newest title, its three newest, \
          or three with a picture and opening lines.
          """
        )
        .font(.subheadline)
        .foregroundStyle(Color(.groundDim))
        .textCase(nil)
      }
    }
    .listStyle(.insetGrouped)
    .onGround()
    .contentMargins(.top, 8, for: .scrollContent)
    .refreshable { await feeds.refresh() }
  }

  private func name(_ site: Site) -> some View {
    HStack(spacing: 11) {
      FollowedIcon(site: site).frame(width: 24, height: 24)
      VStack(alignment: .leading, spacing: 1) {
        Text(site.title).lineLimit(1)
        if let latest = site.posts.first {
          Text(latest.published, format: .relative(presentation: .named))
            .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .frame(minHeight: 60).contentShape(.rect)
  }
}
