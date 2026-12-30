import SkyreaderKit
import SwiftUI
import UniformTypeIdentifiers

/// Add to Skyreader, and what its field starts with.
struct Adding: Identifiable {
  let id = UUID()
  var text = ""
  /// Even if it looks like a page, it's to be followed.
  var isToFollow = false
  /// Where a page is read that's added there. Nil for over the tabs.
  var read: ((String) -> Void)?
}

struct AddButton: View {
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    Button("Add", systemImage: "plus") { prompts.adding = Adding() }
  }
}

/// One field for a link to read, or a site or a person to follow, by address or by name. A site's
/// latest posts show before it's followed. Under the field, what isn't an address.
struct AddSheet: View {
  /// Once this has gone.
  let read: (Save) -> Void
  @Environment(FeedsModel.self) private var feeds
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  @Environment(\.dismiss) private var dismiss
  @State private var text: String
  /// The text that's to be followed, though it's a page's address.
  @State private var toFollow: String?
  @State private var submissions = 0
  @State private var isChoosingFile = false
  @State private var answer: FoundSites?
  @State private var trouble: String?
  @State private var isLooking = false
  /// Being followed, by its source.
  @State private var following: String?
  /// Why one couldn't be followed.
  @State private var refusal: String?

  init(_ adding: Adding, read: @escaping (Save) -> Void) {
    self.read = read
    _text = State(initialValue: adding.text)
    _toFollow = State(initialValue: adding.isToFollow ? adding.text : nil)
  }

  private var input: AddInput { AddInput(text) }

  /// What to look up, to be followed.
  private enum Lookup: Equatable {
    case name(String)
    case places([String])
  }

  private var lookup: Lookup? {
    let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
    switch input {
    case .empty: return nil
    case .words:
      let name = query.trimmingPrefix("@")
      return name.count > 1 ? .name(String(name)) : nil
    case .link: return toFollow == text ? .places(input.places) : nil
    // "Node.js" may be a name too.
    case .site: return query.contains("/") ? .places(input.places) : .name(query)
    case .person: return .places(input.places)
    }
  }

  var body: some View {
    let input = input
    NavigationStack {
      List {
        switch input {
        case .empty: start
        case .link(let address, let writer) where toFollow != text:
          Section {
            AddressCard(input: input, submissions: submissions, read: open) { dismiss() }
              .id(address)
          }
          Section {
            row(
              writer.map { "Follow @\($0)" } ?? "Follow \(AddInput.host(of: address))",
              "New posts come to you in Feeds", "plus.circle"
            ) { toFollow = text }
            .accessibilityIdentifier("follow-link")
          }
        case .link(let address, _), .site(let address):
          sites
          if model.save(of: address) == nil {
            Section {
              row("Save to Queue", "Only this page, to read", "tray.and.arrow.down") {
                save(address)
              }
              .accessibilityIdentifier("save-to-queue")
            }
          }
        case .person, .words: sites
        }
      }
      .scrollDismissesKeyboard(.immediately)
      .safeAreaInset(edge: .top) {
        FindField(
          "Paste a link, site or @name", text: $text, id: "add-field", isReady: text.isEmpty,
          offersPaste: true
        )
        .onSubmit { submissions += 1 }
        .padding(.horizontal, 20).padding(.vertical, 6)
      }
      .navigationTitle("Add to Skyreader")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .fileImporter(
      isPresented: $isChoosingFile, allowedContentTypes: [.pdf, .epub],
      allowsMultipleSelection: true, onCompletion: add
    )
    .alert(
      "Couldn’t follow it",
      isPresented: .init(get: { refusal != nil }, set: { _ in refusal = nil })
    ) {
    } message: {
      Text(refusal ?? "")
    }
    // The screen under this can't say it.
    .saysRefusals(of: model)
    .task(id: lookup) { await look() }
    // Feeds may not have been opened yet, and it knows what's followed already.
    .task { if feeds.fetchedAt == nil { await feeds.refresh() } }
  }

  // MARK: With nothing in the field

  @ViewBuilder private var start: some View {
    Section {
      row("Choose a PDF or EPUB", "Read and highlight it like an article", "doc") {
        isChoosingFile = true
      }
    }
    Section {
      VStack(alignment: .leading, spacing: 2) {
        Text("Save from any app").font(.subheadline.weight(.semibold))
        Text("Skyreader is in your phone’s share menu. In Safari, it keeps the page as you see it.")
          .font(.footnote).foregroundStyle(Color(.groundDim))
      }
      .listRowBackground(Color.clear)
      .accessibilityElement(children: .combine)
    }
  }

  private func add(_ result: Result<[URL], any Error>) {
    guard case .success(let files) = result, !files.isEmpty else { return }
    Task {
      let opened = files.filter { $0.startAccessingSecurityScopedResource() }
      await model.add(files: files)
      opened.forEach { $0.stopAccessingSecurityScopedResource() }
      guard model.refusal == nil else { return }
      prompts.done = Done("Adding to your Queue")
      dismiss()
    }
  }

  private func row(
    _ title: String, _ about: LocalizedStringKey, _ icon: String, act: @escaping () -> Void
  ) -> some View {
    Button(action: act) {
      HStack(spacing: 12) {
        Image(systemName: icon).font(.title3).foregroundStyle(Color.accentColor).frame(width: 32)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 1) {
          Text(title).fontWeight(.semibold).lineLimit(2)
          Text(about).font(.footnote).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
      }
      .multilineTextAlignment(.leading)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  // MARK: A page

  private func open(_ save: Save) {
    read(save)
    dismiss()
  }

  private func save(_ address: String) {
    guard model.save(address) else {
      model.refusal = "Your phone couldn’t store that. It may be out of space."
      return
    }
    prompts.done = Done("Saving to your Queue")
    dismiss()
  }

  // MARK: Sites and people

  private func look() async {
    trouble = nil
    guard let lookup else {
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
      switch lookup {
      case .name(let name): found = try await feeds.find(name)
      case .places(let places):
        found = FoundSites(found: try await feeds.find(atAnyOf: places))
      }
    } catch {
      trouble = error.localizedDescription
    }
    guard !Task.isCancelled else { return }
    (answer, self.trouble, isLooking) = (found, trouble, false)
  }

  /// What was found before stays while there's more typing.
  @ViewBuilder private var sites: some View {
    if let answer, !answer.found.isEmpty || !answer.named.isEmpty {
      ForEach(answer.found) { found($0) }
      if !answer.named.isEmpty {
        Section { ForEach(answer.named) { named($0) } }
      }
    } else if let nothing {
      Text(nothing).font(.subheadline).foregroundStyle(Color(.groundDim))
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity).padding(.vertical, 12)
        .listRowBackground(Color.clear)
    } else {
      ProgressView().frame(maxWidth: .infinity).padding(.vertical, 12)
        .listRowBackground(Color.clear)
    }
  }

  /// Nil while it isn't known.
  private var nothing: String? {
    if isLooking { return nil }
    if let trouble { return trouble }
    guard answer != nil else { return "Keep typing a name, or paste an address." }
    return input == .words
      ? "Nothing by that name. An address works too, like example.com or @ada.example."
      : "There’s nothing to follow there."
  }

  private func named(_ site: NamedSite) -> some View {
    Button {
      text = site.siteUrl
      toFollow = site.siteUrl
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

extension View {
  /// Why the server wouldn't have something.
  func saysRefusals(of model: LibraryModel, isOn: Bool = true) -> some View {
    alert(
      "That didn’t work",
      isPresented: .init(get: { isOn && model.refusal != nil }, set: { _ in model.refusal = nil })
    ) {
    } message: {
      Text(model.refusal ?? "")
    }
  }
}
