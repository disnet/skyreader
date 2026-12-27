import CryptoKit
import Foundation
import Observation
import SkyreaderKit

/// A signed-in reader and their library.
struct Reader: Identifiable {
  var id: String
  var handle: String
  var client: SkyreaderClient
  var library: LibraryModel
}

@MainActor
@Observable
final class Session {
  enum State {
    case signedOut
    case signedIn(Reader)
  }

  enum Failure: LocalizedError {
    case refused(String)

    var errorDescription: String? {
      switch self {
      case .refused("signin_restricted"): "This Skyreader server is limited to test accounts."
      case .refused("user_cap_reached"): "Skyreader is full for now. Please try again later."
      case .refused("account_deleting"):
        "Your Skyreader account is still being deleted. Try again in a few minutes."
      case .refused("expired"): "That took too long. Please sign in again."
      case .refused: "Signing in didn’t work. Please try again."
      }
    }
  }

  private(set) var state = State.signedOut
  /// The last session ended without the reader signing out.
  private(set) var hasEnded = false
  /// The last one ended with the reader's account.
  private(set) var hasDeletedAccount = false
  /// While it's being asked for, only the answer says what became of the session.
  @ObservationIgnored private var isDeletingAccount = false
  /// It was asked for, and no answer has said what came of it. Kept, since the app may be ended
  /// before one does.
  private var mayBeDeleted: Bool {
    get { UserDefaults.standard.bool(forKey: "mayBeDeleted") }
    set { UserDefaults.standard.set(newValue, forKey: "mayBeDeleted") }
  }

  init() {
    #if DEBUG
      if CommandLine.arguments.contains("--signed-out") { return }
      if CommandLine.arguments.contains("--sample-library") {
        UserDefaults.standard.removeObject(forKey: "home")
        UserDefaults.standard.removeObject(forKey: "feeds.longList")
        let sample = SampleServer()
        let client = SkyreaderClient(baseURL: Server.local.url, transport: sample)
        if let store = try? LibraryStore(path: nil) {
          let outbox = Outbox(
            folder: URL.temporaryDirectory.appending(path: "Sample", directoryHint: .isDirectory))
          outbox.clear()
          open(
            client, store, did: "did:plc:sample", handle: "sample.skyreader.app", outbox: outbox,
            web: sample)
        }
        return
      }
    #endif
    // The keychain outlives the app: deleting it signs the reader out.
    if !UserDefaults.standard.bool(forKey: "hasLaunched") {
      SavedSignIn.write(nil)
      UserDefaults.standard.set(true, forKey: "hasLaunched")
    }
    Shared.hasLaunched = true
    guard let saved = SavedSignIn.read() else { return }
    // One from before there was a share sheet is where only the app can read it.
    SavedSignIn.write(saved)
    try? open(saved)
  }

  // MARK: Signing in

  /// `authenticate` shows a page and answers with the address it ended on.
  func signIn(
    handle: String, server: Server, authenticate: (URL) async throws -> URL
  ) async throws {
    let secret = Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }).base64URL
    let challenge = Data(SHA256.hash(data: Data(secret.utf8))).base64URL
    var client = SkyreaderClient(baseURL: server.url)
    let page = try await client.signInURL(handle: Self.normalized(handle), challenge: challenge)
    switch SignInCallback(try await authenticate(page)) {
    case .failed("access_denied"): return
    case .failed(let reason): throw Failure.refused(reason)
    case nil: throw Failure.refused("")
    case .code(let code): client.sessionID = try await client.session(for: code, verifier: secret)
    }
    let account = try await client.account()
    let saved = SavedSignIn(
      sessionID: client.sessionID!, did: account.did, handle: account.handle, server: server)
    // Another reader's library has no business staying on the phone.
    for file in Self.files() where !file.lastPathComponent.hasPrefix(Self.file(for: saved)) {
      try? FileManager.default.removeItem(at: file)
    }
    Shared.outbox.clear(except: saved.did)
    try open(saved)
    SavedSignIn.write(saved)
    hasEnded = false
    hasDeletedAccount = false
  }

  /// "@alice.bsky.social " is alice.bsky.social, and so is "alice".
  static func normalized(_ raw: String) -> String {
    var handle = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if handle.hasPrefix("@") { handle.removeFirst() }
    if !handle.contains("."), !handle.hasPrefix("did:") { handle += ".bsky.social" }
    return handle
  }

  private func open(_ saved: SavedSignIn) throws {
    let folder = Self.folder
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let store = try LibraryStore.open(
      path: folder.appendingPathComponent(Self.file(for: saved)).path)
    let client = SkyreaderClient(baseURL: saved.server.url, sessionID: saved.sessionID)
    open(client, store, did: saved.did, handle: saved.handle, outbox: Shared.outbox)
  }

  private func open(
    _ client: SkyreaderClient, _ store: LibraryStore, did: String, handle: String,
    outbox: Outbox? = nil, web: (any HTTPTransport)? = nil
  ) {
    let library = LibraryModel(
      client: client, store: store, shared: outbox.map { ($0, did) }, web: web)
    let id = client.sessionID ?? did
    library.onSignedOut = { [weak self, weak library] in
      if self?.isDeletingAccount == true { return }
      library?.close()
      guard let self, isCurrent(id) else { return }
      if mayBeDeleted { return forgetAccount() }
      // The library stays, with whatever wasn't sent, for when they sign in again.
      SavedSignIn.write(nil)
      hasEnded = true
      state = .signedOut
    }
    state = .signedIn(
      Reader(id: id, handle: handle, client: client, library: library))
  }

  // MARK: Signing out

  /// False, and still signed in, if that would lose something the reader did. Still signed in
  /// too if there's something to tell them first.
  @discardableResult
  func signOut(losingChanges: Bool = false) async -> Bool {
    guard case .signedIn(let reader) = state else { return true }
    if !losingChanges {
      await reader.library.sync()
      let feeds = FeedsModel(library: reader.library)
      await feeds.load()
      await feeds.send()
      // If the session turned out to be over, the sign-in page is showing, and says so.
      // Something it was told of just now, which the library's screen is showing.
      if reader.library.refusal != nil { return true }
      if reader.library.unsentCount > 0 { return !isCurrent(reader.id) }
    }
    try? await reader.client.signOut()
    clearPhone(of: reader)
    return true
  }

  private func clearPhone(of reader: Reader) {
    reader.library.close()
    SavedSignIn.write(nil)
    for file in Self.files() { try? FileManager.default.removeItem(at: file) }
    Shared.outbox.clear()
    hasEnded = false
    mayBeDeleted = false
    state = .signedOut
  }

  // MARK: Deleting the account

  /// Throws, with everything still on the phone, unless the account was deleted. If it can't tell,
  /// `settleDeletion` finds out.
  func deleteAccount() async throws {
    guard case .signedIn(let reader) = state else { return }
    let time = BackgroundTime()
    isDeletingAccount = true
    defer {
      isDeletingAccount = false
      time.end()
    }
    let wasAsked = mayBeDeleted
    mayBeDeleted = true
    do {
      try await reader.client.deleteAccount()
    } catch SkyreaderError.signedOut where wasAsked {
      // It was the last time: that's what ended the session.
    } catch {
      switch error {
      case SkyreaderError.signedOut, SkyreaderError.http(_, SkyreaderClient.billingFailed),
        URLError.notConnectedToInternet:
        mayBeDeleted = false
      default: break
      }
      throw error
    }
    forgetAccount()
  }

  /// After asking without an answer: a session that still works means the account is still there,
  /// and one that's over that it's gone.
  func settleDeletion() async {
    guard mayBeDeleted, !isDeletingAccount, case .signedIn(let reader) = state else { return }
    do {
      _ = try await reader.client.account()
      if !isDeletingAccount { mayBeDeleted = false }
    } catch SkyreaderError.signedOut {
      if isCurrent(reader.id) { forgetAccount() }
    } catch {}
  }

  /// What signing out clears, and what it leaves for the reader's return.
  private func forgetAccount() {
    guard case .signedIn(let reader) = state else { return }
    clearPhone(of: reader)
    hasDeletedAccount = true
    for key in ["handle", "home", "feeds.longList"] {
      UserDefaults.standard.removeObject(forKey: key)
    }
  }

  private func isCurrent(_ id: Reader.ID) -> Bool {
    if case .signedIn(let reader) = state { reader.id == id } else { false }
  }

  // MARK: Libraries on the phone

  private static var folder: URL {
    URL.applicationSupportDirectory.appending(path: "Library", directoryHint: .isDirectory)
  }

  private static func files() -> [URL] {
    (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil))
      ?? []
  }

  private static func file(for signIn: SavedSignIn) -> String {
    "\(signIn.server.rawValue)-\(signIn.did.replacing(/[^A-Za-z0-9.]/, with: "-")).sqlite"
  }
}

extension Data {
  fileprivate var base64URL: String {
    base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing(
      "=", with: "")
  }
}
