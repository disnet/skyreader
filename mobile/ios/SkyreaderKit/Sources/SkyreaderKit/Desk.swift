import Foundation

/// The few saves a reader has open in one sitting, to go between. Kept on the phone alone, by
/// the web app's rules (`frontend/src/lib/utils/desk.ts`).
public struct Desk: Codable, Equatable, Sendable {
  /// A sitting, not a second Queue.
  public static let limit = 6

  /// Their rkeys, from left to right.
  public private(set) var pieces: [String] = []
  /// Those that were in the Archive already, so being there doesn't take them off.
  private var staying: Set<String> = []
  /// Links to go on it once their pages have been saved, as they're in the text.
  public private(set) var awaited: [String] = []

  public init() {}

  public var isFull: Bool { pieces.count >= Self.limit }

  /// The open save among them, and any others there's no room for: they come first.
  public func around(_ open: String, and others: [String] = []) -> [String] {
    let all = others.filter { !pieces.contains($0) } + pieces
    return all.contains(open) ? all : [open] + all
  }

  /// Puts one on it, or moves it: next to `other`, or else at the end. False if it's full.
  @discardableResult
  public mutating func put(_ rkey: String, after other: String? = nil) -> Bool {
    guard rkey != other else { return pieces.contains(rkey) }
    guard pieces.contains(rkey) || !isFull else { return false }
    pieces.removeAll { $0 == rkey }
    let place = other.flatMap(pieces.firstIndex).map { $0 + 1 } ?? pieces.count
    pieces.insert(rkey, at: place)
    return true
  }

  /// Puts one where it was, or at the start. False if it's full.
  @discardableResult
  public mutating func put(_ rkey: String, at place: Int) -> Bool {
    guard !pieces.contains(rkey) else { return true }
    guard !isFull else { return false }
    pieces.insert(rkey, at: min(max(place, 0), pieces.count))
    return true
  }

  public mutating func take(_ rkey: String) { pieces.removeAll { $0 == rkey } }

  /// What was put on it from the Archive stays.
  mutating func keepArchived(_ isNew: (String) -> Bool) {
    staying = staying.intersection(pieces).union(pieces.filter(isNew))
  }

  /// False if it's full.
  mutating func await(_ link: String) -> Bool {
    if awaited.contains(link) { return true }
    guard pieces.count + awaited.count < Self.limit else { return false }
    awaited.append(link)
    return true
  }

  /// Takes in what became of the saves on it, and the pages to come.
  mutating func settle(
    isArchived: (String) -> Bool?, saved: (String) -> String?, isComing: (String) -> Bool
  ) {
    pieces.removeAll { rkey in
      guard let isArchived = isArchived(rkey) else { return true }
      return isArchived && !staying.contains(rkey)
    }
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
  public func onDesk(around open: String, and others: [String] = []) -> [Save] {
    desk.around(open, and: others).compactMap { library.saves[$0] }
  }

  /// Changes it, or leaves it as it is if `change` answers that there's no room.
  @discardableResult
  public func changeDesk(_ change: (inout Desk) -> Bool) -> Bool {
    var desk = desk
    guard change(&desk) else { return false }
    desk.keepArchived { library.saves[$0]?.isArchived == true && !self.desk.pieces.contains($0) }
    keep(desk)
    return true
  }

  /// Saves the page a link goes to, for the Desk once it's here. False if the Desk is full, or
  /// the phone couldn't keep it.
  public func putOnDesk(_ link: String, called text: String, from source: Save) -> Bool {
    var desk = desk
    guard desk.await(link), save(link, called: text, from: source) else { return false }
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
