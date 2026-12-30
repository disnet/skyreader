import SkyreaderKit
import SwiftUI
import UIKit

/// What's open from Home. Its page grows out of the place it has there until it fills the
/// screen, and goes back to it, under a finger or by itself.
@MainActor @Observable
final class HomeReading {
  /// What a page can grow out of.
  enum Spot: Hashable {
    case desk(String)
    case save(HomeSection, String)
    /// In a lane, which may be half off the screen.
    case lane(HomeSection, String)
    /// The highlight's card, and the words on it.
    case highlight, words
    /// The same, for one of several.
    case listed(HighlightID, Listing), listedWords(HighlightID, Listing)
    /// A save on the page of highlights.
    case highlighted(String)
    /// On the Feeds page, by its site and itself.
    case post(String, String)
  }

  /// Where highlights are listed. One can be in two of them at once.
  enum Listing: Hashable { case pins, list, lookBack }

  struct Piece: Identifiable {
    let id = UUID()
    let rkey: String
    let spot: Spot
    /// If it's from the Feeds page. Then `rkey` isn't one.
    var post: OpenedPost?
    var look: Look?
    var cover: PagePicture?
  }

  /// A highlight's words, on their way to where they are in the text.
  struct Flight {
    let passage: Passage
    let from: CGRect
    var y: Double
  }

  let pictures = PagePictures()
  /// The whole screen's, as the reader's page has it.
  var layout = PageLayout() { didSet { pictures.layout = layout } }

  private(set) var piece: Piece?
  /// The one open by now: the reader may have gone on along the Desk.
  @ObservationIgnored var current = ""
  /// From 0, in its place, to 1, filling the screen.
  private(set) var amount = 0.0
  /// How far a finger has moved it to the right.
  private(set) var aside = 0.0
  private(set) var opacity = 1.0
  private(set) var flight: Flight?
  /// Its place, and whether that shows something other than the page.
  private(set) var from = CGRect.zero
  private(set) var isSoft = false
  private(set) var isMoving = false
  private(set) var isClosing = false
  /// For its card, which shows once the page has gone.
  @ObservationIgnored var isTakingPicture = false

  /// The one in the middle of the Desk.
  var centered: String?
  /// Finding a piece for the Desk's empty place.
  var isPicking = false

  /// Where each is on the screen.
  @ObservationIgnored private var spots: [Spot: (keeper: UUID, frame: CGRect)] = [:]
  private var aimed: Spot?
  @ObservationIgnored private var isUnfolding = false
  /// Goes up with each movement, for what's left of the one before to be let go.
  @ObservationIgnored private var movement = 0

  private var isStill: Bool { UIAccessibility.isReduceMotionEnabled }

  /// Whether the page that belongs there is out of its place.
  func isOut(_ spot: Spot) -> Bool { piece != nil && aimed == spot && !isSoft }

  // MARK: Opening

  func open(_ rkey: String, at spot: Spot) {
    open(Piece(rkey: rkey, spot: spot, cover: pictures.kept[rkey]?.picture))
  }

  func open(_ post: OpenedPost) {
    open(Piece(rkey: post.post.id, spot: post.spot, post: post))
  }

  /// Something that was just added, over whatever is open. It has no place to grow out of.
  func openInstead(_ rkey: String) {
    if piece != nil { end() }
    open(rkey, at: .desk(rkey))
  }

  private func open(_ piece: Piece) {
    guard self.piece == nil else { return }
    aimed = piece.spot
    locate()
    amount = isStill ? 1 : 0
    opacity = isStill ? 0 : 1
    current = piece.rkey
    self.piece = piece
    move(for: 0.46) {
      withAnimation(.spring(duration: 0.46, bounce: 0)) { self.amount = 1 }
      withAnimation(.easeOut(duration: 0.2)) { self.opacity = 1 }
    }
  }

  /// Opens a text at a highlight. It's shown once it has got there, around the words.
  func look(at highlight: HighlightID, passage: Passage, in listing: Listing? = nil) {
    let spot = listing.map { Spot.listed(highlight, $0) } ?? .highlight
    let words = listing.map { Spot.listedWords(highlight, $0) } ?? .words
    guard piece == nil, let from = spots[words]?.frame else { return }
    aimed = spot
    locate()
    amount = 1
    opacity = 0
    flight = isStill ? nil : Flight(passage: passage, from: from, y: from.minY)
    current = highlight.save
    // One that began further up is shown from its start.
    let y = max(from.minY, layout.top + 60)
    let piece = Piece(rkey: highlight.save, spot: spot, look: Look(id: highlight.id, y: y))
    self.piece = piece
    isMoving = true
    isUnfolding = true
    movement += 1
    Task {
      // Starting the page can take a while, and it may not be in the text any more.
      try? await Task.sleep(for: .seconds(1.5))
      if self.piece?.id == piece.id { unfold(at: nil) }
    }
  }

  /// The words are at `y` in the text, if they're there.
  func unfold(at y: Double?) {
    guard isUnfolding else { return }
    isUnfolding = false
    if y == nil { flight = nil }
    move(for: 0.38) {
      withAnimation(.spring(duration: 0.38, bounce: 0)) {
        if let y { self.flight?.y = y }
        self.opacity = 1
      }
    } then: {
      withAnimation(.easeOut(duration: 0.16)) { self.flight = nil }
    }
  }

  /// Puts what was found in the Desk's empty place, and opens it from there.
  func choose(_ rkey: String, on model: LibraryModel) {
    guard isPicking else { return }
    // A link can be to one that's on it already, which stays where it is.
    model.changeDesk { if $0.pieces.contains(rkey) { $0.keep(rkey) } else { $0.put(rkey) } }
    isPicking = false
    centered = rkey
    Task {
      // Its card has to be there first.
      try? await Task.sleep(for: .seconds(0.1))
      open(rkey, at: .desk(rkey))
    }
  }

  // MARK: Going back

  func goBack() {
    guard piece != nil, !isClosing else { return }
    isClosing = true
    isUnfolding = false
    flight = nil
    aim()
    move(for: 0.42) {
      self.locate()
      withAnimation(.spring(duration: 0.42, bounce: 0)) {
        if self.isStill {
          self.opacity = 0
        } else {
          self.amount = 0
          self.aside = 0
        }
      }
    } then: {
      for _ in 0..<15 where self.isTakingPicture { try? await Task.sleep(for: .seconds(0.03)) }
      self.end()
    }
  }

  /// There's nothing left to go back: it was archived, or deleted.
  func leave() {
    guard piece != nil else { return }
    isClosing = true
    move(for: 0.25) {
      withAnimation(.easeOut(duration: 0.25)) { self.opacity = 0 }
    } then: {
      self.end()
    }
  }

  func hold() {
    guard piece != nil, !isClosing else { return }
    movement += 1
    isMoving = true
    aim()
  }

  func pull(by distance: Double) {
    guard isMoving, !isClosing, !isStill, layout.width > 0 else { return }
    locate()
    let distance = max(0, distance)
    amount = 1 - min(0.55, 0.62 * distance / layout.width)
    aside = 0.42 * distance
  }

  func letGo(after distance: Double, speed: Double) {
    guard isMoving, !isClosing else { return }
    if speed > -100, distance > 0.28 * layout.width || speed > 450 { return goBack() }
    move(for: 0.3) {
      withAnimation(.spring(duration: 0.3, bounce: 0)) {
        self.amount = 1
        self.aside = 0
      }
    }
  }

  private func end() {
    piece = nil
    aimed = nil
    isClosing = false
    isMoving = false
    aside = 0
  }

  private func move(
    for seconds: Double, _ change: @escaping @MainActor () -> Void,
    then finish: @escaping @MainActor () async -> Void = {}
  ) {
    isMoving = true
    movement += 1
    let movement = movement
    Task {
      // Drawn where it starts from first, and Home as it is by now.
      try? await Task.sleep(for: .seconds(0.03))
      guard movement == self.movement else { return }
      change()
      try? await Task.sleep(for: .seconds(seconds))
      guard movement == self.movement else { return }
      isMoving = false
      await finish()
    }
  }

  // MARK: Places

  fileprivate func keep(_ frame: CGRect, of spot: Spot, by keeper: UUID) {
    spots[spot] = (keeper, frame)
  }

  /// Unless another has taken its place, as the next highlight does before the last has faded.
  fileprivate func forget(_ spot: Spot, by keeper: UUID) {
    if spots[spot]?.keeper == keeper { spots[spot] = nil }
  }

  /// Back to where it was opened from. If that's gone, or another piece is open by now, to its
  /// page on the Desk.
  private func aim() {
    guard let piece else { return }
    // Another of the site's by now, maybe. One with no place there goes off the bottom.
    if case .post(let site, _) = piece.spot {
      aimed = .post(site, current)
      return
    }
    if case .desk = piece.spot {
    } else if current == piece.rkey, visible(piece.spot) != nil {
      aimed = piece.spot
      return
    }
    aimed = .desk(current)
    centered = current
  }

  private func locate() {
    let place = aimed.flatMap(visible)
    if place != nil, case .desk = aimed { isSoft = false } else { isSoft = true }
    // One with no place to be seen goes off the bottom of the screen.
    from =
      place
      ?? CGRect(
        x: 0.2 * layout.width, y: layout.height, width: 0.6 * layout.width,
        height: 0.4 * layout.height)
  }

  private func visible(_ spot: Spot) -> CGRect? {
    guard let frame = spots[spot]?.frame, frame.width > 0 else { return nil }
    // Between the clock and the tabs.
    guard frame.maxY > layout.top, frame.minY < layout.height - 90 else { return nil }
    // One at the end of a lane is often half off the screen. On the Desk that's the next one.
    var reach: Double = 0
    switch spot {
    case .lane, .listed(_, .pins): reach = frame.width / 2
    default: break
    }
    guard frame.midX + reach > 0, frame.midX - reach < layout.width else { return nil }
    return frame
  }
}

extension View {
  /// Says where on the screen this is.
  func spot(_ spot: HomeReading.Spot, in home: HomeReading) -> some View {
    modifier(SpotKeeper(spot: spot, home: home))
  }
}

private struct SpotKeeper: ViewModifier {
  let spot: HomeReading.Spot
  let home: HomeReading
  /// Not said again when it comes back to the screen in the same place, as with another tab.
  @State private var place: CGRect?
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) {
        $0.frame(in: .global)
      } action: {
        place = $0
        home.keep($0, of: spot, by: id)
      }
      .onAppear { if let place { home.keep(place, of: spot, by: id) } }
      .onDisappear { home.forget(spot, by: id) }
  }
}

/// The page opened from Home, over everything.
struct OpenedPage: View {
  let home: HomeReading
  @Environment(LibraryModel.self) private var model

  var body: some View {
    GeometryReader { screen in
      ZStack(alignment: .topLeading) {
        if let piece = home.piece {
          // For its bar, and the way back in that.
          Growing(
            home: home, screen: screen.size,
            page: NavigationStack {
              if let post = piece.post {
                PostScreen(post, home: home)
              } else {
                ReaderScreen(piece, library: model, home: home)
              }
            }
          )
          .accessibilityAddTraits(.isModal)
          .id(piece.id)
        }
        Flying(home: home)
      }
    }
    .ignoresSafeArea()
    .allowsHitTesting(home.piece != nil)
  }
}

/// Apart from what makes the page, which then isn't made anew for each move of a finger.
private struct Growing<Page: View>: View {
  let home: HomeReading
  let screen: CGSize
  let page: Page

  var body: some View {
    page
      .modifier(
        Grown(
          amount: home.amount, aside: home.aside, from: home.from, isSoft: home.isSoft,
          screen: screen)
      )
      .opacity(home.opacity)
  }
}

private struct Flying: View {
  let home: HomeReading

  var body: some View {
    if let flight = home.flight {
      flight.passage.frame(width: flight.from.width)
        .offset(x: flight.from.minX, y: flight.y)
        .allowsHitTesting(false).accessibilityHidden(true)
        .transition(.opacity)
    }
  }
}

/// Puts a whole screen part of the way out of its place, which shows only the top of it.
private struct Grown: ViewModifier, Animatable {
  var amount: Double
  var aside: Double
  let from: CGRect
  let isSoft: Bool
  let screen: CGSize

  nonisolated var animatableData: AnimatablePair<Double, Double> {
    get { AnimatablePair(amount, aside) }
    set { (amount, aside) = (newValue.first, newValue.second) }
  }

  func body(content: Content) -> some View {
    let left: Double = 1 - min(1, max(0, amount))
    let across: Double = from.width / max(1, screen.width)
    let start: Double = max(0.05, across)
    let scale: Double = 1 - (1 - start) * left
    let hidden: Double = max(0, screen.height - from.height / start)
    let height: Double = screen.height - hidden * left
    // As round as its card there, and as the screen on the way.
    let card: Double = (isSoft ? 22 : HomeDesk.cornerRadius) / start
    let round: Double = 40 * min(1, 8 * left)
    let shape = TopPart(height: height, cornerRadius: card * left + round * (1 - left))
    let shade: Double = left > 0 ? 0.17 : 0
    let shown: Double = isSoft ? min(1, 3.5 * (1 - left)) : 1
    let x: Double = from.minX * left + aside
    let y: Double = from.minY * left
    // Always the same views, or the page would start over.
    return
      content
      .clipShape(shape)
      .background {
        shape.fill(Color(.page))
          .shadow(color: .black.opacity(shade), radius: 14 / scale, y: 6 / scale)
      }
      .scaleEffect(scale, anchor: .topLeading)
      .offset(x: x, y: y)
      .opacity(shown)
  }
}

private struct TopPart: Shape {
  let height: Double
  let cornerRadius: Double

  func path(in rect: CGRect) -> Path {
    let part = CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: height)
    return Path(roundedRect: part, cornerRadius: cornerRadius, style: .continuous)
  }
}
