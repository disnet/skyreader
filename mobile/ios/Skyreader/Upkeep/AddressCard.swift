import CoreTransferable
import SkyreaderKit
import SwiftUI

/// What an address in Find or in Add to Skyreader turned out to be, and what to do with it: a page
/// is read or saved, a site or a person followed. A page's title says it's the right one, and the
/// server keeps what it read for the save.
struct AddressCard: View {
  let input: AddInput
  /// Goes up with the keyboard's button, which reads a page. A site's name may be a search too.
  let submissions: Int
  let read: (Save) -> Void
  /// What to do once it's saved, with nothing to open.
  let saved: () -> Void
  /// For a site or a person, which are looked up elsewhere.
  var follow: () -> Void = {}
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts
  @State private var page: SharedPage.Article?
  @State private var isLooking = false
  @State private var note: Note?
  /// It's in the outbox.
  @State private var isWaiting = false
  @State private var isOpening = false
  @State private var isShown = true

  private enum Note { case blocked, offline, waiting, full }

  private var address: String? {
    switch input {
    case .link(let address, _), .site(let address): address
    default: nil
    }
  }

  private var isPage: Bool { if case .link = input { true } else { false } }

  var body: some View {
    let there = address.flatMap { model.save(of: $0) }
    VStack(alignment: .leading, spacing: 4) {
      Text(title(there)).font(.headline).lineLimit(3)
      if let about = about(there) {
        Text(about).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
      }
      if there == nil, let note {
        Text(words(note)).font(.subheadline).foregroundStyle(.secondary)
          .padding(.top, 4).accessibilityIdentifier("address-note")
      }
      // A list first offers its row less height than it needs.
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { buttons(there) }
        VStack(alignment: .leading, spacing: 8) { buttons(there) }
      }
      .font(.subheadline.weight(.semibold))
      .buttonBorderShape(.capsule).controlSize(.large)
      .padding(.top, 8)
    }
    .multilineTextAlignment(.leading)
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .task { await look() }
    .onChange(of: submissions) { if isPage, !isOpening { readNow() } }
    .onChange(of: note) { if let note { announce(words(note)) } }
    .onAppear { isShown = true }
    .onDisappear { isShown = false }
  }

  @ViewBuilder private func buttons(_ there: Save?) -> some View {
    if !isPage {
      Button("Follow", action: follow).buttonStyle(.borderedProminent)
        .accessibilityIdentifier("address-follow")
    } else {
      Button(action: readNow) {
        Text("Read now").opacity(isOpening ? 0 : 1).overlay { if isOpening { ProgressView() } }
      }
      .buttonStyle(.borderedProminent).disabled(isOpening)
      .accessibilityIdentifier("read-now")
    }
    if there == nil, !isWaiting, address != nil {
      Button("Save to Queue", action: save).buttonStyle(.bordered).disabled(isOpening)
        .accessibilityIdentifier("save-to-queue")
    }
  }

  private func title(_ there: Save?) -> String {
    switch input {
    case .person(let id): return "@" + id
    case .site(let address): return AddInput.host(of: address)
    default:
      if let there { return there.displayTitle }
      if let title = page?.title, !title.isEmpty { return title }
      return address ?? ""
    }
  }

  private func about(_ there: Save?) -> String? {
    guard isPage, let address else { return "New posts come to you in Feeds" }
    let host = AddInput.host(of: address)
    if isLooking, there == nil { return "Looking at \(host)…" }
    let time = there == nil ? page?.wordCount.flatMap { minutes($0) } : there?.minutes
    return [
      there == nil ? nil : "Already saved", there == nil ? page?.author : there?.author,
      time.map { Save.duration(minutes: $0) }, host,
    ].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func minutes(_ words: Int) -> Int? { words > 0 ? max(1, (words + 100) / 200) : nil }

  private func words(_ note: Note) -> String {
    switch note {
    case .blocked:
      "That site blocks automated readers. You can still save the link, or open it in Safari and share it to Skyreader to keep its text."
    case .offline: "You’re offline. You can save it now, and it will come once you’re connected."
    case .waiting: "It’s saved on your phone, and will be in your Queue once Skyreader has it."
    case .full: "Your phone couldn’t store that. It may be out of space."
    }
  }

  private func announce(_ words: String) {
    AccessibilityNotification.Announcement(words).post()
  }

  private func look() async {
    // Also when it's scrolled back to.
    guard isPage, page == nil, note == nil, let address, model.save(of: address) == nil else {
      return
    }
    isWaiting = model.isWaiting(address)
    isLooking = true
    defer { isLooking = false }
    // A typed one is looked at once it stops changing.
    try? await Task.sleep(for: .seconds(0.3))
    guard !Task.isCancelled else { return }
    do {
      let page = try await model.look(at: address)
      guard !Task.isCancelled else { return }
      self.page = page
      if let title = page.title { announce(title) }
    } catch SkyreaderError.blocked {
      if !Task.isCancelled { note = .blocked }
    } catch let error as URLError where error.code != .timedOut {
      if !Task.isCancelled { note = .offline }
    } catch {
      // The save finds out for itself.
    }
  }

  private func readNow() {
    guard let address else { return }
    if let there = model.save(of: address) { return read(there) }
    note = nil
    // If it was only just deleted, that has to go first.
    prompts.done = nil
    guard model.save(address, called: page?.title ?? "") else {
      note = .full
      return
    }
    isOpening = true
    Task {
      await model.sync()
      isOpening = false
      isWaiting = model.isWaiting(address)
      let save = model.save(of: address)
      if !isShown {
        // Put away meanwhile, it's only saved.
        if save != nil { prompts.done = Done("Saved to your Queue") }
      } else if let save {
        read(save)
      } else if isWaiting {
        note = .waiting
      }
    }
  }

  private func save() {
    guard let address else { return }
    guard model.save(address, called: page?.title ?? "") else {
      note = .full
      return
    }
    prompts.done = Done(
      note == .offline ? "Saved, for when you’re online" : "Saving to your Queue")
    saved()
  }
}

/// One of the system's, so pasting asks for nothing.
struct PasteLink: View {
  @Binding var text: String

  var body: some View {
    PasteButton(payloadType: Pasted.self) { pasted in
      let link = pasted.first?.text
      Task { @MainActor in if let link { text = link } }
    }
    .labelStyle(.iconOnly).buttonBorderShape(.capsule)
  }

  /// A link copied as one, or as text.
  private struct Pasted: Transferable {
    let text: String

    static var transferRepresentation: some TransferRepresentation {
      ProxyRepresentation(importing: { (url: URL) in Pasted(text: url.absoluteString) })
      ProxyRepresentation(importing: { (text: String) in Pasted(text: text) })
    }
  }
}
