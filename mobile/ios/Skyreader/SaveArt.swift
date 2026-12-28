import CoreImage
import ImageIO
import SkyreaderKit
import SwiftUI

/// The icon of the site a save is from, or its first letter.
struct SiteIcon: View {
  let save: Save
  @Environment(LibraryModel.self) private var model

  var body: some View {
    Thumbnail(key: "icon \(host)", make: { Thumbnails.small($0, pixels: 96) }) {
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
    Thumbnail(
      key: "site \(site.icon ?? site.siteUrl ?? site.rkey)",
      make: { Thumbnails.small($0, pixels: 96) }
    ) {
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
      Thumbnail(key: "post \(url.absoluteString)", make: { Thumbnails.small($0, pixels: 1200) }) {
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

/// Someone's picture, or their first letter.
struct Avatar: View {
  let mention: Mention
  @Environment(LibraryModel.self) private var model

  var body: some View {
    Thumbnail(
      key: "avatar \(mention.avatar?.absoluteString ?? mention.did)",
      make: { Thumbnails.small($0, pixels: 120) }
    ) {
      guard let url = mention.avatar else { return nil }
      return await model.picture(at: url)
    } otherwise: {
      Text(String(mention.name.first { $0.isLetter || $0.isNumber } ?? "·").uppercased())
        .font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.cover(for: mention.did))
    }
    .clipShape(.circle)
    .accessibilityHidden(true)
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
      Thumbnail(key: key, make: { Thumbnails.small($0, pixels: 480) }) {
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

/// The colours of a save's picture, softly, to go on with it under the words below: they start
/// with those along its bottom edge. Fills the room it's given.
struct CoverColors: View {
  let save: Save
  /// The picture's own, its height for its width.
  let shape: Double
  @Environment(LibraryModel.self) private var model

  var body: some View {
    if let key = model.coverID(of: save) {
      Thumbnail(
        key: "colors " + key, make: { [shape] in Thumbnails.colors(of: $0, shape: shape) },
        isStretched: true
      ) {
        await model.cover(of: save)
      } otherwise: {
        Color.clear
      }
      .accessibilityHidden(true)
    }
  }
}

/// How a save begins, as on its page, for when it has no picture. Its site's icon if there's
/// nothing to say.
struct Opening: View {
  let save: Save
  let size: Double
  @Environment(LibraryModel.self) private var model
  @State private var found: (id: String, words: String?)?

  var body: some View {
    // Asked again when texts have come.
    let id = "\(save.rkey) \(model.textRound)"
    ZStack {
      if let found, found.words == nil {
        SiteIcon(save: save).frame(width: 28, height: 28)
      }
      // As much of it as there's room for.
      Color.clear.overlay(alignment: .topLeading) {
        Text(found?.words ?? "").font(.system(size: size, design: .serif)).lineSpacing(size * 0.2)
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
      }
      .fadesOut(from: 0.4)
    }
    .accessibilityHidden(true)
    .task(id: id) {
      guard found?.id != id else { return }
      let words = await model.opening(of: save)
      if !Task.isCancelled { found = (id, words) }
    }
  }
}

extension View {
  /// Towards the bottom, into what's behind it.
  func fadesOut(from start: Double) -> some View {
    mask {
      LinearGradient(
        gradient: .eased(from: start) { Color.black.opacity(1 - $0) }, startPoint: .top,
        endPoint: .bottom)
    }
  }
}

extension Gradient {
  /// From 0 at `start` to 1 at the end, with no edge to be seen at either.
  static func eased(from start: Double, _ color: (Double) -> Color) -> Gradient {
    Gradient(
      stops: (0...8).map { step in
        let along = Double(step) / 8
        return Stop(
          color: color(along * along * (3 - 2 * along)), location: start + (1 - start) * along)
      })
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
  let make: @Sendable (Data) -> UIImage?
  /// Out of its shape, to fill the frame with all of it.
  var isStretched = false
  let load: () async -> Picture?
  @ViewBuilder let otherwise: Otherwise
  /// Told when none came.
  var onNothing: () -> Void = {}
  @Environment(LibraryModel.self) private var model
  @State private var loaded: (key: String, image: UIImage)?

  var body: some View {
    Group {
      if let image = Thumbnails.kept(key) ?? (loaded?.key == key ? loaded?.image : nil) {
        if isStretched {
          Image(uiImage: image).resizable()
        } else {
          Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }
        }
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
      guard let picture, let image = await Thumbnails.make(from: picture.data, make)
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

  static func make(
    from data: Data, _ make: @escaping @Sendable (Data) -> UIImage?
  ) async -> UIImage? {
    await Task.detached { make(data) }.value
  }

  nonisolated static func small(_ data: Data, pixels: Int) -> UIImage? {
    image(data, pixels: pixels).map { UIImage(cgImage: $0) }
  }

  /// Costly to make, and safe to use from anywhere. The graphics chip isn't there for an app that
  /// has just been left.
  nonisolated(unsafe) private static let blurring = CIContext(options: [
    .useSoftwareRenderer: true, .cacheIntermediates: false,
  ])

  /// The middle of it in this shape, turned upside down and small, its colours run into each
  /// other.
  nonisolated static func colors(of data: Data, shape: Double) -> UIImage? {
    guard let whole = image(data, pixels: 96) else { return nil }
    let (width, height) = (Double(whole.width), Double(whole.height))
    let across = min(width, height / shape)
    let down = across * shape
    let middle = CGRect(
      x: (width - across) / 2, y: (height - down) / 2, width: across, height: down)
    guard let part = whole.cropping(to: middle.integral),
      let small = flipped(part, width: 60, height: Int((60 * shape).rounded()))
    else { return nil }
    let colors = CIImage(cgImage: small)
    // Its edges go on for ever, or they would let the ground in.
    let soft = colors.clampedToExtent().applyingGaussianBlur(sigma: 9)
    return blurring.createCGImage(soft, from: colors.extent).map { UIImage(cgImage: $0) }
  }

  nonisolated private static func flipped(
    _ image: CGImage, width: Int, height: Int
  ) -> CGImage? {
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.interpolationQuality = .high
    context.translateBy(x: 0, y: CGFloat(height))
    context.scaleBy(x: 1, y: -1)
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
  }

  /// Never the whole picture in memory: some are many times the size of the screen.
  nonisolated private static func image(_ data: Data, pixels: Int) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: pixels,
      ] as [CFString: Any] as CFDictionary)
  }
}
