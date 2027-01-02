import Foundation

/// What a reader has open, to go between, by the web app's rules (`frontend/src/lib/utils/desk.ts`):
/// what's opened lies there loose, and the next takes its place, unless it was kept. Those kept are
/// on all the reader's devices (`Save.deskPlace`), and the loose one on this phone alone.
public struct Desk: Codable, Equatable, Sendable {
  /// Their rkeys, from left to right.
  public private(set) var pieces: [String] = []
  /// The one that makes way for the next. The others stay until they're taken off.
  public private(set) var loose: String?
  /// Loose because the reader unpinned it, so going on from it doesn't pin it again.
  private var unpinned: String?
  /// It was only looked into: opened, and neither kept nor unpinned.
  public func isOnlyLookedInto(_ rkey: String) -> Bool { loose == rkey && unpinned != rkey }
  /// Those that were in the Archive already, so being there doesn't take them off.
  private var staying: Set<String> = []
  /// Links to go on it once their pages have been saved, as they're in the text.
  public private(set) var awaited: [String] = []
  /// It has been put together with the one on the reader's other devices. Nil from before there
  /// was one there.
  private(set) var isJoined: Bool?

  public init() {}

  /// Those that stay, from left to right.
  var kept: [String] { pieces.filter { $0 != loose } }

  /// The open save among them. It comes first while it isn't there.
  public func around(_ open: String) -> [String] {
    pieces.contains(open) ? pieces : [open] + pieces
  }

  /// Lays one down that was just opened, in place of the loose one: first, or next to the one
  /// whose link it is, which is kept. One that's there already stays as it is.
  public mutating func lay(_ rkey: String, after other: String? = nil) {
    guard !pieces.contains(rkey) else { return }
    if loose == other { loose = nil }
    if let loose { take(loose) }
    pieces.insert(rkey, at: other.flatMap(pieces.firstIndex).map { $0 + 1 } ?? 0)
    loose = rkey
    unpinned = nil
  }

  /// Has one stay where it is, or puts it first.
  public mutating func keep(_ rkey: String) { put(rkey, at: 0) }

  /// The reader goes on from one to another, which keeps it, unless they had unpinned it.
  public mutating func goOn(from rkey: String) {
    if loose != rkey || isOnlyLookedInto(rkey) { keep(rkey) }
  }

  /// The reader unpins one: the next one opened takes its place.
  public mutating func loosen(_ rkey: String) {
    guard pieces.contains(rkey), loose != rkey else { return }
    if let loose { take(loose) }
    loose = rkey
    unpinned = rkey
  }

  /// Puts one on it to stay, or moves it: next to `other`, or else at the end.
  public mutating func put(_ rkey: String, after other: String? = nil) {
    if loose == rkey { loose = nil }
    guard rkey != other else { return }
    pieces.removeAll { $0 == rkey }
    let place = other.flatMap(pieces.firstIndex).map { $0 + 1 } ?? pieces.count
    pieces.insert(rkey, at: place)
  }

  /// Puts one where it was, to stay. One that's there already isn't moved.
  public mutating func put(_ rkey: String, at place: Int) {
    if loose == rkey { loose = nil }
    guard !pieces.contains(rkey) else { return }
    pieces.insert(rkey, at: min(max(place, 0), pieces.count))
  }

  /// Puts one back that was taken off, as it was: loose, unless another is by now.
  public mutating func putBack(_ rkey: String, at place: Int, loose wasLoose: Bool) {
    guard !pieces.contains(rkey) else { return }
    put(rkey, at: place)
    if wasLoose, loose == nil { loose = rkey }
  }

  public mutating func take(_ rkey: String) {
    pieces.removeAll { $0 == rkey }
    if loose == rkey { loose = nil }
  }

  /// What was put on it from the Archive stays.
  mutating func keepArchived(_ isNew: (String) -> Bool) {
    staying = staying.intersection(pieces).union(pieces.filter(isNew))
  }

  mutating func await(_ link: String) {
    if !awaited.contains(link) { awaited.append(link) }
  }

  /// Lays it as the reader's devices have it: `pinned`, in order, are those kept on them all.
  /// One taken off elsewhere goes, unless it's the one they have `open`: that's loose then, and
  /// going on from it doesn't pin it again. So do those that are gone, and a loose one that was
  /// archived. Answers, the first time, with those only this phone has.
  mutating func settle(
    pinned: [String], open: String? = nil, isArchived: (String) -> Bool?
  ) -> [String] {
    let shared = Set(pinned)
    staying.formUnion(pinned.filter { isArchived($0) == true })
    pieces.removeAll { rkey in
      guard !shared.contains(rkey) else { return false }
      guard let isArchived = isArchived(rkey) else { return true }
      return isArchived && !staying.contains(rkey)
    }
    if let loose, shared.contains(loose) || !pieces.contains(loose) { self.loose = nil }
    var own = kept.filter { !shared.contains($0) }
    if isJoined == true {
      if let open, own.contains(open) { loosen(open) }
      own = []
    }
    isJoined = true
    // The loose one stays beside what it was beside.
    let other = pieces.prefix { $0 != loose }.last(where: shared.contains)
    pieces = pinned
    if let loose { pieces.insert(loose, at: other.flatMap(pieces.firstIndex).map { $0 + 1 } ?? 0) }
    staying.formIntersection(pieces + own)
    return own
  }

  /// Puts the links' pages on it that have been saved by now.
  mutating func receive(saved: (String) -> String?, isComing: (String) -> Bool) {
    for link in awaited {
      if let rkey = saved(link) {
        awaited.removeAll { $0 == link }
        put(rkey)
      } else if !isComing(link) {
        awaited.removeAll { $0 == link }
      }
    }
  }

  /// A piece and its place (`Save.deskPlace`), if it has one. Two at the same place stand by
  /// rkey, on every device.
  struct Placed {
    var rkey: String
    var place: Double?

    func isBefore(_ other: Placed) -> Bool {
      (place ?? 0, rkey) < (other.place ?? 0, other.rkey)
    }
  }

  /// The places that put `pieces` in the order they're given in: the ones they have, but for as
  /// few as possible, which go between those around them. The web app's `deskPlaces`.
  static func places(for pieces: [Placed]) -> [Double] {
    // The longest run already in order stays. For each piece, the longest that ends with it.
    var runs: [(length: Int, before: Int?)] = []
    var last: Int?
    for (index, piece) in pieces.enumerated() {
      var run: (length: Int, before: Int?) = (piece.place == nil ? 0 : 1, nil)
      if piece.place != nil {
        for earlier in 0..<index
        where pieces[earlier].place != nil && pieces[earlier].isBefore(piece)
          && runs[earlier].length >= run.length
        {
          run = (runs[earlier].length + 1, earlier)
        }
        if last.map({ run.length > runs[$0].length }) ?? true { last = index }
      }
      runs.append(run)
    }
    var places: [Double?] = pieces.map { _ in nil }
    while let index = last {
      places[index] = pieces[index].place
      last = runs[index].before
    }

    var start = 0
    while start < places.count {
      guard places[start] == nil else {
        start += 1
        continue
      }
      let end = places[start...].firstIndex { $0 != nil } ?? places.count
      let left = start > 0 ? places[start - 1] : nil
      let right = end < places.count ? places[end] : nil
      let count = Double(end - start)
      var step = 1.0
      if let left, let right { step = (right - left) / (count + 1) }
      var place = left ?? right.map { $0 - count - 1 } ?? -1
      for index in start..<end {
        let next = place + step
        // No room left between two: start the count afresh.
        if next <= place || right.map({ next >= $0 }) == true {
          return pieces.indices.map(Double.init)
        }
        places[index] = next
        place = next
      }
      start = end
    }
    return places.compactMap { $0 }
  }
}

extension LibraryModel {
  /// The saves to go between with one of them open, from left to right.
  public func onDesk(around open: String) -> [Save] {
    desk.around(open).compactMap { library.saves[$0] }
  }

  public func changeDesk(_ change: (inout Desk) -> Void) {
    var desk = desk
    change(&desk)
    desk.keepArchived { library.saves[$0]?.isArchived == true && !self.desk.pieces.contains($0) }
    share(desk, was: self.desk)
    keep(desk)
  }

  /// Saves the page a link goes to, for the Desk once it's here. False if the phone couldn't
  /// keep it.
  public func putOnDesk(_ link: String, called text: String, from source: Save) -> Bool {
    guard save(link, called: text, from: source) else { return false }
    var desk = desk
    desk.await(link)
    keep(desk)
    return true
  }

  /// Takes in what the reader's other devices did, and the pages that have come, once the whole
  /// library is here.
  func settleDesk() {
    layDesk()
    var desk = desk
    desk.receive(saved: { save(of: $0)?.rkey }, isComing: isWaiting)
    share(desk, was: self.desk)
    keep(desk)
  }

  /// Lays it as the places say. The first time, what only this phone has is put with the rest.
  func layDesk() {
    var desk = desk
    let pinned = library.saves.values.filter { $0.deskPlace != nil }
      .map { Desk.Placed(rkey: $0.rkey, place: $0.deskPlace) }
      .sorted { $0.isBefore($1) }.map(\.rkey)
    let own = desk.settle(
      pinned: pinned, open: openPiece, isArchived: { library.saves[$0]?.isArchived })
    var joined = desk
    for rkey in own { joined.put(rkey) }
    share(joined, was: desk) { last in
      // Long ago, so that whatever was done on the others wins: not near 0, which the server
      // could take for no time at all. One from the Archive was put here after it was archived,
      // and the server dates that by when it heard.
      last > 0 ? last + 60_000 : 1_000_000_000_000
    }
    // Couldn't be stored: another time.
    guard own.allSatisfy({ library.saves[$0]?.deskPlace != nil }) else { return }
    keep(joined)
  }

  /// Tells the reader's other devices what was pinned, moved and taken off. Only the pieces that
  /// moved get a new place.
  private func share(
    _ desk: Desk, was: Desk, at time: ((Milliseconds) -> Milliseconds)? = nil
  ) {
    let before = was.kept
    let now = desk.kept
    guard before != now else { return }
    let off = before.filter { !now.contains($0) && library.saves[$0]?.deskPlace != nil }
    let pieces = now.compactMap { rkey -> Desk.Placed? in
      guard let save = library.saves[rkey] else { return nil }
      // Taken off elsewhere, or still to be put together with theirs: `layDesk` sees to it.
      if save.deskPlace == nil, before.contains(rkey) { return nil }
      return Desk.Placed(rkey: rkey, place: save.deskPlace)
    }
    let changes =
      off.map { Change.desk(save: $0, place: nil) }
      + zip(pieces, Desk.places(for: pieces)).filter { $0.place != $1 }
      .map { .desk(save: $0.rkey, place: $1) }
    if !changes.isEmpty { enact(changes, at: time) }
  }

  private func keep(_ desk: Desk) {
    guard desk != self.desk else { return }
    self.desk = desk
    // One that can't be kept is still there until the app closes.
    try? store.keep(desk)
  }
}
