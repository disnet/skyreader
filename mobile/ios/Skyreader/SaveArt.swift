import ImageIO
import SkyreaderKit
import SwiftUI

/// The icon of the site a save is from, or its first letter.
struct SiteIcon: View {
  let save: Save
  @Environment(LibraryModel.self) private var model

  var body: some View {
    Thumbnail(key: "icon \(host)", pixels: 96) {
      await model.icon(of: save)
    } otherwise: {
      Text(String(initial).uppercased())
        .font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.cover(for: host))
    }
    .clipShape(.rect(cornerRadius: 5))
    .accessibilityHidden(true)
  }

  private var host: String { save.webURL?.host()?.lowercased() ?? save.displayTitle }

  private var initial: Character {
    let name = host.hasPrefix("www.") ? host.dropFirst(4) : host[...]
    return name.first { $0.isLetter || $0.isNumber } ?? "·"
  }
}

/// The same for a site the reader follows.
struct FollowedIcon: View {
  let site: Site
  @Environment(LibraryModel.self) private var model

  var body: some View {
    Thumbnail(key: "site \(site.icon ?? site.siteUrl ?? site.rkey)", pixels: 96) {
      await model.icon(of: site)
    } otherwise: {
      Text(String(site.title.first { $0.isLetter || $0.isNumber } ?? "·").uppercased())
        .font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.cover(for: site.title))
    }
    .clipShape(.rect(cornerRadius: 5))
    .accessibilityHidden(true)
  }
}

/// A post's picture, across its card. Takes no room when there's none.
struct PostPicture: View {
  let url: URL
  @Environment(LibraryModel.self) private var model
  @State private var isMissing = false

  var body: some View {
    if !isMissing {
      Thumbnail(key: "post \(url.absoluteString)", pixels: 1200) {
        await model.picture(at: url)
      } otherwise: {
        Color(.tertiarySystemFill)
      } onNothing: {
        // With no connection it may still come.
        isMissing = model.isMissing(pictureAt: url)
      }
      .aspectRatio(16 / 9, contentMode: .fit)
      .clipShape(.rect(cornerRadius: 14))
      .accessibilityHidden(true)
    }
  }
}

/// A save's picture, or a book's cover. Takes no room when there's none.
struct Cover: View {
  let save: Save
  /// Fills the room it's given, rather than having a size and corners of its own.
  var isPlain = false
  /// Told when it turns out there's none.
  var onMissing: () -> Void = {}
  @Environment(LibraryModel.self) private var model
  /// The one that turned out not to be there.
  @State private var missing: String?

  var body: some View {
    if let key = model.coverID(of: save), key != missing {
      Thumbnail(key: key, pixels: 480) {
        await model.cover(of: save)
      } otherwise: {
        Color(.tertiarySystemFill)
      } onNothing: {
        // With no connection it may still come.
        guard model.coverID(of: save) == nil else { return }
        missing = key
        onMissing()
      }
      .frame(width: isPlain ? nil : save.kind == .book ? 52 : 76, height: isPlain ? nil : 76)
      .clipShape(.rect(cornerRadius: isPlain ? 0 : save.kind == .book ? 6 : 14))
      .accessibilityHidden(true)
    }
  }
}

extension Color {
  /// One of a few cloth colours, always the same for the same thing.
  fileprivate static func cover(for name: String) -> Color {
    let cloths: [UInt32] = [0x3D5A45, 0x5B6B7A, 0x8A6A2C, 0x7A3A3A, 0x4A5A8A, 0x2F6B6B]
    let hash = name.utf8.reduce(UInt32(5381)) { $0 &* 33 &+ UInt32($1) }
    let cloth = cloths[Int(hash % UInt32(cloths.count))]
    return Color(
      red: Double(cloth >> 16) / 255, green: Double(cloth >> 8 & 0xFF) / 255,
      blue: Double(cloth & 0xFF) / 255)
  }
}

/// A picture made small, filling its frame, once there is one.
private struct Thumbnail<Otherwise: View>: View {
  /// What it's remembered by.
  let key: String
  /// Its longer side.
  let pixels: Int
  let load: () async -> Picture?
  @ViewBuilder let otherwise: Otherwise
  /// Told when none came.
  var onNothing: () -> Void = {}
  @Environment(LibraryModel.self) private var model
  @State private var loaded: (key: String, image: UIImage)?

  var body: some View {
    Group {
      if let image = Thumbnails.kept(key) ?? (loaded?.key == key ? loaded?.image : nil) {
        Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }
      } else {
        otherwise
      }
    }
    .task(id: "\(model.artRound) \(key)") {
      if let image = Thumbnails.kept(key) {
        loaded = (key, image)
        return
      }
      guard loaded?.key != key else { return }
      let picture = await load()
      guard let picture, let image = await Thumbnails.make(from: picture.data, pixels: pixels)
      else {
        if !Task.isCancelled { onNothing() }
        return
      }
      Thumbnails.keep(image, key)
      loaded = (key, image)
    }
  }
}

@MainActor
private enum Thumbnails {
  private static let images = NSCache<NSString, UIImage>()

  static func kept(_ key: String) -> UIImage? { images.object(forKey: key as NSString) }

  static func keep(_ image: UIImage, _ key: String) {
    images.setObject(image, forKey: key as NSString)
  }

  /// Never the whole picture in memory: some are many times the size of the screen.
  static func make(from data: Data, pixels: Int) async -> UIImage? {
    await Task.detached {
      guard let source = CGImageSourceCreateWithData(data as CFData, nil),
        let image = CGImageSourceCreateThumbnailAtIndex(
          source, 0,
          [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
          ] as [CFString: Any] as CFDictionary)
      else { return nil }
      return UIImage(cgImage: image)
    }.value
  }
}
