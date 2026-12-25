import Foundation
import SkyreaderKit

/// What the app and its share sheet both reach.
enum Shared {
  static let group = "group.app.skyreader.ios"

  static var outbox: Outbox {
    // A build that isn't signed has no group: the app then has an outbox of its own.
    let folder =
      FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
      ?? URL.applicationSupportDirectory
    return Outbox(folder: folder.appending(path: "Shared", directoryHint: .isDirectory))
  }
}
