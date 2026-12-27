import Foundation

#if canImport(ImageIO)
  import ImageIO
#endif
#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The pictures a list shows beside its saves. Nil when there's none, and the app draws one.
extension LibraryModel {
  /// The icon of the site it's from, as the web app shows it.
  public func icon(of save: Save) async -> Picture? {
    guard let url = URL(string: save.url), ["http", "https"].contains(url.scheme?.lowercased()),
      let host = url.host?.lowercased()
    else { return nil }
    return await art("icon:" + host) { [store] in
      let kept = await Task.detached { try? store.picture(host, in: LibraryStore.icons) }.value
      if let kept { return kept }
      var icon = URLComponents(string: "https://www.google.com/s2/favicons")!
      icon.queryItems = [.init(name: "domain", value: host), .init(name: "sz", value: "64")]
      guard let picture = try await self.fetchLive(icon.url!, isAhead: false) else { return nil }
      _ = await Task.detached { try? store.keep(picture, host, in: LibraryStore.icons) }.value
      return picture
    }
  }

  /// What a save's cover is known by. Nil when there's none to leave room for: it names no
  /// picture and isn't a book, or it turned out that it can't be had.
  public func coverID(of save: Save) -> String? {
    let id: String
    if let url = save.imageURL {
      id = save.rkey + " " + url.absoluteString
    } else if save.kind == .book, save.wantsText || textVersions[save.rkey] != nil {
      // An archived book's text only comes when it's opened, and its cover is in there.
      id = save.rkey + " book " + save.textVersion
    } else {
      return nil
    }
    return missingArt.contains(id) ? nil : id
  }

  /// What the opening of a save's text is known by: another once the text has come, or changed.
  public func openingID(of save: Save) -> String {
    // Asked again then.
    _ = textRound
    return save.rkey + " " + (textVersions[save.rkey] ?? "")
  }

  /// The first words of a save, to show where it has no picture: those of its text if that's on
  /// the phone, or else what it says of itself.
  public func opening(of save: Save) async -> String? {
    await Task.detached { [store] in
      // Enough to get past what comes before them.
      (try? store.text(of: save.rkey, limit: 20000))?.opening ?? save.plainDescription
    }.value
  }

  /// Its own picture, or a book's cover, made small.
  public func cover(of save: Save) async -> Picture? {
    guard let id = coverID(of: save) else { return nil }
    return await art(id) { [store] in
      let kept = await Task.detached { try? store.cover(id, of: save.rkey) }.value
      if let kept { return kept }
      guard let source = try await self.coverSource(of: save),
        let picture = try await self.fetchWaiting(source, in: save.rkey)
      else { return nil }
      return await self.keepCover(picture, id, of: save.rkey)
    }
  }

  private func coverSource(of save: Save) async throws -> PictureSource? {
    if let url = save.imageURL { return .web(url) }
    // On a new phone the list is there before the texts are.
    if textVersions[save.rkey] == nil, await text(of: save) == .unreachable {
      throw URLError(.notConnectedToInternet)
    }
    let start = await Task.detached { [store] in try? store.text(of: save.rkey, limit: 4000) }.value
    if let path = start.flatMap(PictureSource.coverPath) { return .book(path) }
    // A newer text is on its way, and may have one.
    if textVersions[save.rkey] != save.textVersion { throw URLError(.notConnectedToInternet) }
    return nil
  }

  /// Nil if it can't be drawn.
  private func keepCover(_ picture: Picture, _ id: String, of rkey: String) async -> Picture? {
    await Task.detached { [store] in
      guard let small = picture.small else { return nil }
      try? store.keepCover(small, id, of: rkey)
      return small
    }.value
  }

  /// The covers of what's to read, over Wi-Fi only. False if it had to stop.
  func fetchCovers() async -> Bool {
    for save in toRead {
      guard !Task.isCancelled else { return false }
      guard let url = save.imageURL, let id = coverID(of: save), fetchingArt[id] == nil,
        (try? store.hasCover(id, of: save.rkey)) == false
      else { continue }
      do {
        guard let picture = try await fetch(.web(url), in: save.rkey, isAhead: true),
          await keepCover(picture, id, of: save.rkey) != nil
        else {
          missingArt.insert(id)
          continue
        }
      } catch {
        return false
      }
    }
    return true
  }

  /// Fetches each once, however many rows ask, and not again if it can't be had.
  private func art(
    _ key: String, _ fetch: @escaping () async throws -> Picture?
  ) async -> Picture? {
    if missingArt.contains(key) { return nil }
    if let fetching = fetchingArt[key] { return await fetching.value }
    let task = Task { () -> Picture? in
      do {
        let picture = try await fetch()
        if picture == nil { missingArt.insert(key) }
        return picture
      } catch {
        isArtWaiting = true
        return nil
      }
    }
    fetchingArt[key] = task
    let picture = await task.value
    fetchingArt[key] = nil
    return picture
  }
}

extension Save {
  fileprivate var imageURL: URL? {
    image.flatMap(URL.init).flatMap {
      ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil
    }
  }
}

extension String {
  /// Where an article's HTML gets going: from its first paragraph of any length, past the
  /// bylines and dates, as many words as could fill a card.
  var opening: String? {
    var words = ""
    for paragraph in matches(of: /<p\b[^>]*>((?s:.*?))(?:<\/p>|$)/) {
      let text = String(paragraph.1).withoutMarkup
      guard !words.isEmpty || text.count >= 60 else { continue }
      words += (words.isEmpty ? "" : " ") + text
      if words.count > 400 { break }
    }
    return words.isEmpty ? nil : String(words.prefix(500))
  }

  /// What's cut off in the middle of a tag goes too.
  private var withoutMarkup: String {
    replacing(/<[^>]*(?:>|$)/, with: "").decodingEntities.split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
  }
}

extension Picture {
  /// Enough for a list, in place of what may be many megabytes.
  var small: Picture? {
    #if canImport(ImageIO)
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 480,
      ]
      let made = NSMutableData()
      guard let source = CGImageSourceCreateWithData(data as CFData, nil),
        let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
      else { return nil }
      let isOpaque = [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
      let type = isOpaque ? "public.jpeg" : "public.png"
      guard let file = CGImageDestinationCreateWithData(made, type as CFString, 1, nil)
      else { return nil }
      CGImageDestinationAddImage(file, image, nil)
      guard CGImageDestinationFinalize(file) else { return nil }
      return Picture(data: made as Data, type: isOpaque ? "image/jpeg" : "image/png")
    #else
      return self
    #endif
  }
}

extension PictureSource {
  /// The picture a book opens with, when its first section is only that (the web app's
  /// `epubCoverPath`).
  static func coverPath(in html: String) -> String? {
    guard let section = html.firstMatch(of: /^\s*<section\b[^>]*>((?s:.*?))<\/section>/)?.1,
      let path = section.firstMatch(of: /<img\b[^>]*\sdata-epub-src="([^"]*)"/)?.1,
      section.replacing(/<[^>]*>/, with: "").allSatisfy(\.isWhitespace)
    else { return nil }
    let decoded = String(path).decodingEntities
    return decoded.isEmpty ? nil : decoded
  }
}
