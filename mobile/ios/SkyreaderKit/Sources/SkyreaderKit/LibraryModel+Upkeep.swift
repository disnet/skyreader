import Foundation

/// Tending the library: the same done to several saves at once, and files added to it.
extension LibraryModel {
  /// Does it to each of these instead of the save it names. Answers with how many it couldn't be
  /// done to, such as those with no room for another tag.
  @discardableResult
  public func perform(_ change: Change, toAll rkeys: [String]) -> Int {
    perform(rkeys.map(change.moved(to:)))
  }

  /// The most the server takes, for either kind.
  private static let mostBytes = 50 * 1024 * 1024

  /// Adds PDFs and EPUBs, now or when there's a connection. They're copied, so the originals are
  /// only needed until this is done.
  public func add(files: [URL]) async {
    guard let shared else { return }
    var refused: [String] = []
    for file in files {
      let name = file.lastPathComponent
      let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
      // A book can also be a folder.
      guard let page = SharedPage(file: file, did: shared.did), values?.isRegularFile == true else {
        refused.append("“\(name)” isn’t a PDF or EPUB that Skyreader can read.")
        continue
      }
      guard let size = values?.fileSize, size <= Self.mostBytes else {
        refused.append("“\(name)” is too large. Files up to 50 MB can be added.")
        continue
      }
      let outbox = shared.outbox
      do {
        try await Task.detached { try outbox.add(page, copying: file) }.value
      } catch {
        refused.append("Your phone couldn’t store “\(name)”. It may be out of space.")
      }
    }
    if !refused.isEmpty { refusal = refused.joined(separator: "\n\n") }
    notePostsComing()
    Task { await sync() }
  }

  /// Sends the files that wait, one after another. What else the reader does goes on being synced
  /// meanwhile.
  func sendFiles() {
    guard sendingFiles == nil, nextFile(after: []) != nil else { return }
    isSendingFiles = true
    sendingFiles = Task {
      var tried: Set<String> = []
      while !Task.isCancelled, let page = nextFile(after: tried) {
        tried.insert(page.rkey)
        await send(page)
      }
      isSendingFiles = false
      sendingFiles = nil
    }
  }

  private func nextFile(after tried: Set<String>) -> SharedPage? {
    sharedPages.first {
      $0.file != nil && !tried.contains($0.rkey) && !heldFiles.contains($0.rkey)
    }
  }

  private func send(_ page: SharedPage) async {
    guard var file = page.file else { return }
    var reason: String?
    do {
      guard let copy = shared?.outbox.contents(of: page),
        let bytes = try? Data(contentsOf: copy, options: .mappedIfSafe)
      else { throw SkyreaderError.fileRefused("The file couldn’t be read.") }
      try await client.upload(file, bytes, as: page.rkey)
    } catch SkyreaderError.fileRefused(let why) {
      reason = why
    } catch SkyreaderError.signedOut {
      onSignedOut?()
      return
    } catch SkyreaderError.http(let status, _) where status >= 500 && (file.failures ?? 0) >= 2 {
      reason = "Skyreader had trouble with it. You could add it again later."
    } catch SkyreaderError.http(let status, _) where status != 429 {
      heldFiles.insert(page.rkey)
      var page = page
      if status >= 500 { file.failures = (file.failures ?? 0) + 1 }
      page.file = file
      try? shared?.outbox.add(page)
      return
    } catch {
      return
    }
    shared?.outbox.remove(page)
    if let reason {
      let new = "“\(page.name)” wasn’t saved. \(reason)"
      refusal = refusal.map { $0 + "\n\n" + new } ?? new
      notePostsComing()
    } else {
      await sync()
    }
  }
}

extension SkyreaderClient {
  /// Throws if it should be tried again later.
  func upload(
    _ file: SharedPage.File, _ bytes: Data, as rkey: String
  ) async throws {
    let type =
      switch file.kind {
      case .pdf: "application/pdf"
      case .epub: "application/epub+zip"
      }
    do {
      try await post(
        file: bytes, type: type, to: "/api/saved/\(file.kind.rawValue)",
        ["rkey": rkey, "name": file.name])
    } catch SkyreaderError.alreadySaved {
      // Nothing new will show, so that has to be said.
      throw SkyreaderError.fileRefused("You’ve already saved it.")
    } catch SkyreaderError.http(status: 409, _) {
      // It got there the last time, and the answer didn't.
    } catch SkyreaderError.http(let status, let message)
      where (400..<500).contains(status) && status != 429 && message != "scope_upgrade_required"
    {
      throw SkyreaderError.fileRefused("Skyreader couldn’t read it.")
    }
  }
}

extension SharedPage {
  /// The link in what the reader typed or pasted, which may have words around it, or lack its
  /// "https://".
  public static func address(in text: String) -> String? {
    if let link = text.firstMatch(of: /https?:\/\/[\p{L}\p{N}\[]\S*/.ignoresCase()) {
      var link = link.0
      // On its own it's taken as it is.
      while link != text.trimmed, let last = link.last {
        // One it was in, not one of its own.
        let isOpened = [")": "(", "]": "["][last].map(link.contains) ?? false
        guard ".,;:!?>)]\"'’”»".contains(last), !isOpened else { break }
        link.removeLast()
      }
      return String(link)
    }
    let typed = text.trimmed
    let isAddress = typed.wholeMatch(
      of:
        /([\p{L}\p{N}]([\p{L}\p{N}\-]*[\p{L}\p{N}])?\.)+(\p{L}{2,}|xn--[a-z0-9\-]+)(:\d+)?([\/?#]\S*)?/
        .ignoresCase())
    guard isAddress != nil else { return nil }
    return "https://" + typed
  }
}
