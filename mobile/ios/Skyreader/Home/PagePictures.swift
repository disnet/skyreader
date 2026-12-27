import SkyreaderKit
import SwiftUI
import UIKit

/// How each page on the Desk looks where it was left, for its card on Home. The page just closed
/// leaves its own. The rest are opened behind everything, one after another, to be taken.
@MainActor @Observable
final class PagePictures {
  /// All that changes how a page looks.
  struct Pose: Equatable {
    var layout: PageLayout
    var settings: ReaderSettings
    var isDark: Bool
    var title: String
    var version: String?
    var highlights: [String]
    var place: Place?
  }

  struct Kept {
    let picture: PagePicture
    /// Where the highlights are, from 0 to 1 down the whole text.
    let marks: [Double]
    let pose: Pose
  }

  private(set) var kept: [String: Kept] = [:]
  /// The one having its picture taken.
  private(set) var sitter: ReaderController?
  @ObservationIgnored var layout = PageLayout()
  /// Those with no text to show, so that it isn't asked for each time.
  @ObservationIgnored private var blank: [String: Pose] = [:]

  func pose(of save: Save, in library: LibraryModel, isDark: Bool) -> Pose {
    Pose(
      layout: layout, settings: .saved, isDark: isDark, title: save.displayTitle,
      version: save.updatedAt, highlights: save.highlights.compactMap { $0["id"]?.string },
      // One left long ago opens from the top.
      place: library.isNewReading(save.rkey) ? nil : library.place(in: save.rkey))
  }

  /// Takes those that are missing, or no longer how it looks. Forgets any others.
  func take(_ poses: [String: Pose], in order: [String], of library: LibraryModel) async {
    kept = kept.filter { poses[$0.key] != nil }
    for rkey in order {
      guard !Task.isCancelled else { return }
      guard let pose = poses[rkey], kept[rkey]?.pose != pose, blank[rkey] != pose else { continue }
      let reader = ReaderController(rkey: rkey, library: library, isSitting: true)
      sitter = reader
      defer { if sitter === reader { sitter = nil } }
      await reader.load()
      if reader.text == .none { blank[rkey] = pose }
      guard reader.text == .ready else { continue }
      for _ in 0..<600 where !reader.isDrawn && !Task.isCancelled {
        try? await Task.sleep(for: .seconds(0.05))
      }
      // For its pictures.
      try? await Task.sleep(for: .seconds(0.2))
      guard !Task.isCancelled else { return }
      await keep(reader, pose)
    }
  }

  /// As the reader leaves it. Not one that was only looked into, which is somewhere else.
  func take(from reader: ReaderController, in library: LibraryModel) async {
    guard let save = reader.save, reader.look == nil else { return }
    let isDark = reader.webView.traitCollection.userInterfaceStyle == .dark
    await keep(reader, pose(of: save, in: library, isDark: isDark))
  }

  private func keep(_ reader: ReaderController, _ pose: Pose) async {
    reader.send(.marks)
    guard let picture = await reader.makePicture() else { return }
    // It says where they are on its next frame.
    if !pose.highlights.isEmpty { try? await Task.sleep(for: .seconds(0.05)) }
    kept[reader.rkey] = Kept(picture: picture, marks: reader.marks, pose: pose)
  }
}

/// Where the pictures are taken: a page as large as the screen, with everything else over it.
/// WebKit draws only what's in a window.
struct PageStudio: View {
  let home: HomeReading
  @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
  @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn

  var body: some View {
    ZStack {
      Color.clear
      if let sitter = home.pictures.sitter {
        ReaderPage(
          reader: sitter, step: StepBack(), home: nil,
          isPaged: sitter.settings.layout == .pages, isOut: false,
          isUnderNavigation: !isVoiceOverOn && !isSwitchControlOn, showsNavigation: true
        ) {
          sitter.top = $0.top
        }
        .id(sitter.rkey)
      }
    }
    .ignoresSafeArea()
    .allowsHitTesting(false)
    .accessibilityHidden(true)
    .background {
      GeometryReader { screen in
        let insets = screen.safeAreaInsets
        Color.clear.onChange(
          of: PageLayout(
            origin: CGPoint(x: insets.leading, y: 0), top: insets.top,
            bottom: max(insets.bottom, 16),
            width: screen.size.width + insets.leading + insets.trailing,
            height: screen.size.height + insets.top + insets.bottom), initial: true
        ) { home.layout = $1 }
      }
      .ignoresSafeArea(.keyboard)
    }
  }
}
