import SkyreaderKit
import SwiftUI
import UIKit

enum PublicComposer: Identifiable {
  case linkblog
  /// With these highlights, to begin with.
  case bluesky([String])

  var id: Bool { if case .linkblog = self { true } else { false } }
}

/// What a reader opens for something to be public, and is told.
struct PublicSheets: ViewModifier {
  @Bindable var reader: ReaderController
  let save: Save?
  let library: LibraryModel

  func body(content: Content) -> some View {
    content
      .publicActs(reader.acts)
      .sheet(item: $reader.composer) {
        if let save {
          let highlights = reader.highlightsInOrder()
          switch $0 {
          case .linkblog:
            LinkblogComposer(save: save, highlights: highlights, library: library)
          case .bluesky(let ids):
            BlueskyComposer(save: save, highlights: highlights, picked: ids, library: library)
          }
        }
      }
  }
}

// MARK: - The linkblog

private struct LinkblogComposer: View {
  let save: Save
  let highlights: [ReaderHighlight]
  let library: LibraryModel
  @State private var acts: PublicActs
  @State private var note = ""
  /// The post's, whatever becomes of the first try.
  @State private var rkey = SharedPage.newRkey()
  @FocusState private var isFocused: Bool
  @Environment(\.dismiss) private var dismiss

  init(save: Save, highlights: [ReaderHighlight], library: LibraryModel) {
    self.save = save
    self.highlights = highlights
    self.library = library
    _acts = State(initialValue: PublicActs(library: library))
  }

  private var room: Int { LibraryModel.maxLinkblogNote - note.utf16.count }

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(save.displayTitle).font(.headline).lineLimit(2)
          if let byline = save.byline {
            Text(byline).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
          }
        }
        TextEditor(text: $note).focused($isFocused)
          .overlay(alignment: .topLeading) {
            if note.isEmpty {
              Text("Why it’s worth reading, if you like").foregroundStyle(.tertiary)
                .padding(.top, 8).padding(.leading, 5).allowsHitTesting(false)
                .accessibilityHidden(true)
            }
          }
          .accessibilityLabel("Your note")
          .accessibilityIdentifier("linkblog-note")
        HStack {
          if !highlights.isEmpty {
            Menu("Add a highlight", systemImage: "text.quote") {
              ForEach(highlights) { highlight in
                Button(highlight.words) { quote(highlight) }
              }
            }
          }
          Spacer(minLength: 0)
          if room < 300 {
            Text(room, format: .number).monospacedDigit()
              .foregroundStyle(room < 0 ? .red : .secondary)
              .accessibilityLabel(room < 0 ? "\(-room) characters too many" : "\(room) left")
          }
        }
        .font(.subheadline)
        Text(
          "Anyone can see this on your linkblog\(library.sharing.linkblog.map { ", “\($0.name)”" } ?? "")."
        )
        .font(.footnote).foregroundStyle(.secondary)
      }
      .padding()
      .disabled(acts.isBusy)
      .navigationTitle("Share to your linkblog")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }.disabled(acts.isBusy)
        }
        ToolbarItem(placement: .confirmationAction) {
          if acts.isBusy {
            ProgressView()
          } else {
            Button("Share") {
              acts.perform(.linkblog) {
                try await library.shareToLinkblog(save, note: note, rkey: rkey)
                dismiss()
              }
            }
            .disabled(room < 0)
          }
        }
      }
    }
    .publicActs(acts)
    .interactiveDismissDisabled(!note.isEmpty || acts.isBusy)
    .onAppear { isFocused = true }
  }

  private func quote(_ highlight: ReaderHighlight) {
    let lines = highlight.words.split(separator: "\n").map { "> " + $0 }
    let before = note.trimmingCharacters(in: .whitespacesAndNewlines)
    note = (before.isEmpty ? "" : before + "\n\n") + lines.joined(separator: "\n>\n") + "\n\n"
    isFocused = true
  }
}

// MARK: - Bluesky

private struct BlueskyComposer: View {
  let save: Save
  let highlights: [ReaderHighlight]
  let library: LibraryModel
  @State private var acts: PublicActs
  @State private var words: String
  @State private var picked: Set<String>
  @State private var asImages = true
  /// By quote.
  @State private var images: [String: UIImage] = [:]
  @State private var posted: URL?
  @FocusState private var isFocused: Bool
  @Environment(\.dismiss) private var dismiss

  init(
    save: Save, highlights: [ReaderHighlight], picked: [String], library: LibraryModel
  ) {
    self.save = save
    self.highlights = highlights
    self.library = library
    _acts = State(initialValue: PublicActs(library: library))
    _picked = State(initialValue: Set(picked.prefix(BlueskyPost.maxQuotes)))
    // What they said of it then, for them to change.
    let only = picked.count == 1 ? highlights.first { $0.id == picked[0] } : nil
    _words = State(initialValue: only?.note ?? "")
  }

  private var post: BlueskyPost {
    library.blueskyPost(
      about: save, saying: words,
      quoting: highlights.filter { picked.contains($0.id) }.map(\.words), asImages: asImages)
  }

  var body: some View {
    NavigationStack {
      Group {
        if let posted { done(posted) } else { form }
      }
      .navigationTitle("Post to Bluesky")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if posted != nil {
          ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        } else {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { dismiss() }.disabled(acts.isBusy)
          }
          ToolbarItem(placement: .confirmationAction) {
            if acts.isBusy { ProgressView() } else { Button("Post", action: send) }
          }
        }
      }
    }
    .publicActs(acts)
    .interactiveDismissDisabled(posted == nil && (!words.isEmpty || acts.isBusy))
    .sensoryFeedback(.success, trigger: posted)
    .onAppear { isFocused = true }
  }

  private func done(_ url: URL) -> some View {
    ContentUnavailableView {
      Label("Posted to Bluesky", systemImage: "checkmark.circle")
    } actions: {
      Link("View post", destination: url)
    }
  }

  private var form: some View {
    let post = post
    return Form {
      Section {
        TextField("Say something about it", text: $words, axis: .vertical).lineLimit(3...)
          .focused($isFocused).accessibilityIdentifier("bluesky-words")
      } footer: {
        let room = BlueskyPost.limit - post.text.count
        if post.isTrimmed {
          Text("Too long for Bluesky: the end will be cut, as below.").foregroundStyle(.red)
        } else if room < 100 {
          Text("\(room) characters left")
        }
      }
      if !highlights.isEmpty { quotes }
      Section("Anyone will see") {
        VStack(alignment: .leading, spacing: 12) {
          Text(post.text).accessibilityIdentifier("bluesky-post")
          if post.images.isEmpty {
            card
          } else {
            ForEach(Array(post.images.enumerated()), id: \.offset) { _, quote in
              if let image = images[quote] {
                Image(uiImage: image).resizable().scaledToFit()
                  .clipShape(.rect(cornerRadius: 8))
                  .overlay { RoundedRectangle(cornerRadius: 8).stroke(Color(.separator)) }
                  .accessibilityLabel("Image of “\(quote)”")
              }
            }
          }
        }
        .padding(.vertical, 4)
      }
    }
    .disabled(acts.isBusy)
    .scrollDismissesKeyboard(.interactively)
    .task(id: post.images) {
      for quote in post.images where images[quote] == nil {
        images[quote] = QuoteCard.image(of: quote, from: save)
      }
    }
  }

  private var quotes: some View {
    Section {
      ForEach(highlights) { highlight in
        let isPicked = picked.contains(highlight.id)
        Button {
          picked.formSymmetricDifference([highlight.id])
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
              .foregroundStyle(isPicked ? Color.accentColor : .secondary)
              .accessibilityHidden(true)
            Text(highlight.words).font(.system(.subheadline, design: .serif)).lineLimit(3)
              .foregroundStyle(Color.primary)
          }
        }
        .disabled(!isPicked && picked.count >= BlueskyPost.maxQuotes)
        .accessibilityAddTraits(isPicked ? .isSelected : [])
        .accessibilityIdentifier("bluesky-quote")
      }
      if !picked.isEmpty { Toggle("Quotes as images", isOn: $asImages) }
    } header: {
      Text("Your highlights")
    } footer: {
      Text("Up to \(BlueskyPost.maxQuotes)")
    }
  }

  /// About what Bluesky puts under the words.
  private var card: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(save.displayTitle).font(.subheadline.weight(.semibold)).lineLimit(2)
      if let host = save.webURL?.host() {
        Text(host).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
      }
    }
    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
    .overlay { RoundedRectangle(cornerRadius: 8).stroke(Color(.separator)) }
  }

  private func send() {
    let post = post
    acts.perform(.bluesky) {
      let images = try post.images.map { quote in
        guard let image = QuoteCard.image(of: quote, from: save)?.forBluesky else {
          throw SkyreaderError.unreadable
        }
        return image
      }
      posted = try await library.send(post, about: save, images: images)
    }
  }
}

/// A quote as an image, as the web app draws it (`frontend/src/lib/utils/textShot.ts`): light
/// whatever the phone is, and as large whatever the reader's text size is.
private struct QuoteCard: View {
  let quote: String
  let save: Save

  static func image(of quote: String, from save: Save) -> UIImage? {
    let renderer = ImageRenderer(content: QuoteCard(quote: quote, save: save))
    renderer.scale = 2
    renderer.isOpaque = true
    return renderer.uiImage
  }

  var body: some View {
    HStack(spacing: 20) {
      Color(red: 245 / 255, green: 197 / 255, blue: 24 / 255).opacity(0.7).frame(width: 3)
      VStack(alignment: .leading, spacing: 24) {
        Text(quote).font(.custom("Charter", fixedSize: 20)).lineSpacing(8).lineLimit(24)
          .foregroundStyle(Color(white: 0.1))
        VStack(alignment: .leading, spacing: 4) {
          Text(save.displayTitle).font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Color(white: 0.1))
          if let host = save.webURL?.host() {
            Text(host).font(.system(size: 13)).foregroundStyle(Color(white: 0.4))
          }
        }
        .lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, 40).padding(.vertical, 36)
    .frame(width: 600)
    .background(.white)
  }
}

extension UIImage {
  /// Bluesky takes up to a million bytes.
  fileprivate var forBluesky: QuoteImage? {
    let (width, height) = (Int(size.width * scale), Int(size.height * scale))
    func image(_ data: Data?, _ type: String) -> QuoteImage? {
      data.flatMap {
        $0.count > 950_000
          ? nil : QuoteImage(data: $0, type: type, width: width, height: height)
      }
    }
    return image(pngData(), "image/png")
      ?? image(jpegData(compressionQuality: 0.9), "image/jpeg")
      ?? image(jpegData(compressionQuality: 0.75), "image/jpeg")
  }
}
