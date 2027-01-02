import Foundation

/// Saves deleted just now, which the reader may still want back.
public struct Deletion: Sendable {
  public let rkeys: [String]
  let actions: Set<String>
  /// Where they lay on the Desk.
  let places: [(place: Int, rkey: String)]
  let loose: String?
}

extension LibraryModel {
  /// Takes them off the phone at once. The server hears of it when `finish` is called, and until
  /// then `undo` brings them back.
  public func delete(_ rkeys: [String]) -> Deletion? {
    let places = desk.pieces.enumerated().filter { rkeys.contains($0.element) }
      .map { (place: $0.offset, rkey: $0.element) }
    let loose = desk.loose
    let actions = Set(enact(rkeys.map { .delete(save: $0) }, isHeld: true).map(\.id))
      .intersection(held)
    guard !actions.isEmpty else { return nil }
    return Deletion(rkeys: rkeys, actions: actions, places: places, loose: loose)
  }

  public func undo(_ deletion: Deletion) {
    guard takeBack(deletion.actions) else { return }
    // Those that were kept still have their places.
    if desk.isJoined == true { layDesk() }
    changeDesk { desk in
      // Not one that another device deleted meanwhile.
      for (place, rkey) in deletion.places where library.saves[rkey] != nil {
        desk.putBack(rkey, at: place, loose: rkey == deletion.loose)
      }
    }
    // The same page may have been added again meanwhile, and waited.
    Task { await sync() }
  }

  public func finish(_ deletion: Deletion) { letGo(deletion.actions) }

  /// Asks the server what backs the saves. It may have changed on another device, so an old
  /// answer is worth nothing.
  public func learnBacking() async {
    let isBacked = try? await client.isBacked()
    if isBacked != self.isBacked { self.isBacked = isBacked }
  }
}

extension SkyreaderClient {
  func isBacked() async throws -> Bool? {
    struct Settings: Decodable {
      struct Backing: Decodable { var provider: String }
      var backing: Backing?
    }
    let settings: Settings = try await get("/api/settings")
    return settings.backing.map { $0.provider != "skyreader" }
  }
}
