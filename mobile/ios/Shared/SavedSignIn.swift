import Foundation
import Security

/// Who's signed in, kept where only this app and its share sheet can read it.
struct SavedSignIn: Codable {
  var sessionID: String
  var did: String
  var handle: String
  var server: Server

  private static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app.skyreader.session",
      kSecAttrAccount as String: "session",
    ]
  }

  static func read() -> SavedSignIn? {
    var query = query
    query[kSecReturnData as String] = true
    var found: AnyObject?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess,
      let data = found as? Data
    else { return nil }
    return try? JSONDecoder().decode(SavedSignIn.self, from: data)
  }

  /// False if it couldn't be kept.
  @discardableResult
  static func write(_ signIn: SavedSignIn?) -> Bool {
    SecItemDelete(query as CFDictionary)
    guard let signIn else { return true }
    var query = query
    query[kSecValueData as String] = try? JSONEncoder().encode(signIn)
    // On this phone only: not in a backup restored to another.
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    query[kSecAttrAccessGroup as String] = Shared.group
    var status = SecItemAdd(query as CFDictionary, nil)
    if status == errSecMissingEntitlement {
      query[kSecAttrAccessGroup as String] = nil
      status = SecItemAdd(query as CFDictionary, nil)
    }
    return status == errSecSuccess
  }
}
