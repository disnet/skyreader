import SkyreaderKit
import SwiftUI

/// Finds a site by name or address, and shows its latest posts before it's followed.
struct FindSite: View {
  @Environment(FeedsModel.self) private var feeds
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var answer: FoundSites?
  @State private var trouble: String?
  @State private var isLooking = false
  /// Being followed, by its source.
  @State private var following: String?
  /// Why one couldn't be followed.
  @State private var refusal: String?

  private var query: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    NavigationStack {
      List {
        if let answer {
          ForEach(answer.found) { found($0) }
          if !answer.named.isEmpty {
            Section { ForEach(answer.named) { named($0) } }
          }
        }
      }
      .scrollDismissesKeyboard(.immediately)
      .overlay { nothing }
      .safeAreaInset(edge: .top) {
        FindField("Name or address", text: $text, id: "find-site", isReady: true)
          .textInputAutocapitalization(.never).autocorrectionDisabled()
          .keyboardType(.webSearch)
          .padding(.horizontal, 20).padding(.vertical, 6)
      }
      .navigationTitle("Find a site")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .alert(
      "Couldn’t follow it",
      isPresented: .init(get: { refusal != nil }, set: { _ in refusal = nil })
    ) {
    } message: {
      Text(refusal ?? "")
    }
    .task(id: query) { await look() }
    // Opened from Search, Feeds may not have been yet, which knows what's followed already.
    .task { await feeds.refreshIfOld() }
  }

  private func look() async {
    trouble = nil
    guard query.count > 1 else {
      answer = nil
      isLooking = false
      return
    }
    isLooking = true
    // Once the typing has stopped.
    try? await Task.sleep(for: .seconds(0.5))
    guard !Task.isCancelled else { return }
    var found: FoundSites?
    var trouble: String?
    do {
      found = try await feeds.find(query)
    } catch {
      trouble = error.localizedDescription
    }
    guard !Task.isCancelled else { return }
    (answer, self.trouble, isLooking) = (found, trouble, false)
  }

  @ViewBuilder private var nothing: some View {
    if answer?.found.isEmpty == false || answer?.named.isEmpty == false {
      // Something. What was found before stays while there's more typing.
    } else if isLooking {
      ProgressView()
    } else if let trouble {
      ContentUnavailableView(
        "Nothing found", systemImage: "magnifyingglass", description: Text(trouble))
    } else if answer != nil {
      ContentUnavailableView(
        "Nothing found", systemImage: "magnifyingglass",
        description: Text("Nothing by that name. An address works too."))
    } else {
      Text("A site’s latest posts show here, so you know what you’re following.")
        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        .padding(.horizontal, 40)
    }
  }

  private func named(_ site: NamedSite) -> some View {
    Button {
      text = site.siteUrl
    } label: {
      HStack(spacing: 11) {
        heading(site.title, address: site.siteUrl, icon: site.icon)
        Image(systemName: "chevron.forward").font(.footnote.weight(.semibold))
          .foregroundStyle(.tertiary)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("named-site")
  }

  private func found(_ site: FoundSite) -> some View {
    let followed = feeds.followed(site)
    return Section {
      HStack(spacing: 11) {
        heading(site.title, address: site.siteUrl ?? site.source, icon: site.icon)
        Button {
          if let followed { _ = feeds.unfollow(followed) } else { follow(site) }
        } label: {
          Text(followed == nil ? "Follow" : "Following").font(.subheadline.weight(.semibold))
            .opacity(following == site.source ? 0 : 1)
            .overlay { if following == site.source { ProgressView() } }
        }
        .buttonStyle(.bordered).buttonBorderShape(.capsule)
        .tint(followed == nil ? Color.accentColor : Color.secondary)
        .disabled(following != nil)
        .accessibilityHint(followed == nil ? "" : "Unfollows it")
        .accessibilityIdentifier("follow")
      }
      ForEach(Array(site.posts.enumerated()), id: \.offset) { _, post in
        HStack(alignment: .firstTextBaseline) {
          Text(post.title).lineLimit(2)
          Spacer(minLength: 0)
          if let time = post.publishedAt {
            Text(Date(timeIntervalSince1970: time / 1000).age).font(.footnote)
              .foregroundStyle(.secondary)
          }
        }
      }
    }
  }

  private func heading(_ title: String, address: String, icon: String?) -> some View {
    HStack(spacing: 11) {
      FollowedIcon(site: .init(title: title, siteUrl: address, icon: icon))
        .frame(width: 32, height: 32)
      VStack(alignment: .leading, spacing: 1) {
        Text(title).fontWeight(.semibold).lineLimit(2)
        Text(address.replacing(/^https?:\/\/(www\.)?|\/$/, with: ""))
          .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }

  private func follow(_ site: FoundSite) {
    following = site.source
    Task {
      do {
        try await feeds.follow(site)
      } catch {
        refusal = error.localizedDescription
      }
      following = nil
    }
  }
}
