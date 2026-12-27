import SkyreaderKit
import SwiftUI

/// Makes a rule that keeps some of a site's posts off the page. They're crossed out as it's
/// made, so it's plain what it does.
struct HidePosts: View {
  let site: Site
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.dismiss) private var dismiss
  @State private var words = ""
  /// In words; 0 for any.
  @State private var length = 0

  private var rules: [SiteRule] {
    let words = String(words.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
    return (words.isEmpty ? [] : [.title(words)]) + (length == 0 ? [] : [.under(length)])
  }

  var body: some View {
    let posts = feeds.posts(of: site).filter { !site.hides($0) }
    let rules = rules
    let hidden = Set(posts.filter { post in rules.contains { $0.hides(post) } }.map(\.id))
    NavigationStack {
      List {
        Section {
          TextField("Words in the title", text: $words)
            .autocorrectionDisabled()
            .accessibilityIdentifier("rule-words")
          Picker("Length", selection: $length) {
            Text("Any").tag(0)
            ForEach([100, 300, 1000], id: \.self) { Text(SiteRule.under($0).name).tag($0) }
          }
        } footer: {
          Text("They stay on this site’s own page, crossed out, with the reason.")
        }
        Section {
          ForEach(posts) { row($0, isHidden: hidden.contains($0.id)) }
        }
      }
      .navigationTitle("Hide some posts")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
      .safeAreaInset(edge: .bottom) { hide(rules, hidden.count) }
    }
    // For how long each is.
    .task { _ = await feeds.loadPosts(of: site) }
  }

  private func row(_ post: SitePost, isHidden: Bool) -> some View {
    HStack(alignment: .firstTextBaseline) {
      Text(post.title).strikethrough(isHidden).lineLimit(2)
        .foregroundStyle(isHidden ? .secondary : .primary)
      Spacer(minLength: 0)
      if let count = post.words {
        Text("\(count.formatted()) words").font(.footnote).foregroundStyle(.secondary)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityValue(isHidden ? "To be hidden" : "")
  }

  private func hide(_ rules: [SiteRule], _ count: Int) -> some View {
    Button {
      let undo = withAnimation(.snappy) { feeds.add(rules, to: site) }
      prompts.done = Done("Hidden from your page") { withAnimation(.snappy) { undo() } }
      dismiss()
    } label: {
      Text(
        count == 0
          ? "Nothing matches yet"
          : count == 1 ? "Hide this one, and any like it" : "Hide these \(count), and any like them"
      )
      .fontWeight(.semibold).frame(maxWidth: .infinity).frame(minHeight: 34)
    }
    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
    .disabled(count == 0)
    .accessibilityIdentifier("hide-these")
    .padding(.horizontal, 20).padding(.vertical, 10)
  }
}
