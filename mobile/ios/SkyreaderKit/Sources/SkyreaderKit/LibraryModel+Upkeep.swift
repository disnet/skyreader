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

  /// Which save it is by then, too.
  func deliver(_ page: SharedPage) async throws -> (result: SharingResult, rkey: String) {
    guard let file = page.file else { return try await client.deliver(page) }
    guard let copy = shared?.outbox.contents(of: page),
      let bytes = try? Data(contentsOf: copy, options: .mappedIfSafe)
    else { return (.refused("The file couldn’t be read."), page.rkey) }
    return try await client.upload(file, bytes, as: page.rkey)
  }
}

extension SkyreaderClient {
  /// Throws if it should be tried again later.
  func upload(
    _ file: SharedPage.File, _ bytes: Data, as rkey: String
  ) async throws -> (result: SharingResult, rkey: String) {
    let type =
      switch file.kind {
      case .pdf: "application/pdf"
      case .epub: "application/epub+zip"
      }
    do {
      try await post(
        file: bytes, type: type, to: "/api/saved/\(file.kind.rawValue)",
        ["rkey": rkey, "name": file.name])
      return (.saved, rkey)
    } catch SkyreaderError.alreadySaved {
      // Nothing new will show, so that has to be said.
      return (.refused("It’s already in your Library."), rkey)
    } catch SkyreaderError.http(status: 409, _) {
      // It got there the last time, and the answer didn't.
      return (.saved, rkey)
    } catch SkyreaderError.fileRefused(let reason) {
      return (.refused(reason), rkey)
    } catch SkyreaderError.http(let status, let message)
      where ![429, 503].contains(status) && message != "scope_upgrade_required"
    {
      // Not kept to try again: sending it with every sync could use up what the reader pays for.
      return (.refused("Skyreader couldn’t read it. You could try adding it again."), rkey)
    }
  }
}

extension SharedPage {
  /// The link in what the reader typed or pasted, which may have words around it, or lack its
  /// "https://".
  public static func address(in text: String) -> String? {
    if let link = text.firstMatch(of: /https?:\/\/[^\s\/?#]\S*/.ignoresCase()) {
      return String(link.0)
    }
    let typed = text.trimmed
    guard typed.wholeMatch(of: /[^\s\/:@?#]+\.[^\s\/:@?#.]{2,}([\/?#]\S*)?/) != nil else {
      return nil
    }
    return "https://" + typed
  }
}
