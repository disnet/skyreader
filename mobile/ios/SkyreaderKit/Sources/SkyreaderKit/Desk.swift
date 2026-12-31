import Foundation

/// What a reader has open, to go between. Kept on the phone alone, by the web app's rules
/// (`frontend/src/lib/utils/desk.ts`): what's opened lies there loose, and the next takes its
/// place, unless it was kept.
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

  public init() {}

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

  /// Takes in what became of the saves on it, and the pages to come.
  mutating func settle(
    isArchived: (String) -> Bool?, saved: (String) -> String?, isComing: (String) -> Bool
  ) {
    pieces.removeAll { rkey in
      guard let isArchived = isArchived(rkey) else { return true }
      return isArchived && !staying.contains(rkey)
    }
    if let loose, !pieces.contains(loose) { self.loose = nil }
    for link in awaited {
      if let rkey = saved(link) {
        awaited.removeAll { $0 == link }
        put(rkey)
      } else if !isComing(link) {
        awaited.removeAll { $0 == link }
      }
    }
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

  func settleDesk() {
    var desk = desk
    desk.settle(
      isArchived: { library.saves[$0]?.isArchived }, saved: { save(of: $0)?.rkey },
      isComing: isWaiting)
    keep(desk)
  }

  private func keep(_ desk: Desk) {
    guard desk != self.desk else { return }
    self.desk = desk
    // One that can't be kept is still there until the app closes.
    try? store.keep(desk)
  }
}
