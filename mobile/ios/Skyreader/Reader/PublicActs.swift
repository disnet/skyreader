import AuthenticationServices
import SkyreaderKit
import SwiftUI

/// Does what everyone will see, and says so when it can't. The first time, that can be for
/// want of a permission, which the reader is asked for (`publicActs`).
@MainActor @Observable
final class PublicActs {
  fileprivate struct Asking {
    let needed: PermissionNeeded
    let run: @MainActor () async throws -> Void
  }

  private(set) var isBusy = false
  fileprivate var asking: Asking?
  fileprivate var problem: String?
  @ObservationIgnored private let library: LibraryModel

  init(library: LibraryModel) { self.library = library }

  /// One at a time.
  func perform(_ act: PublicAct, _ run: @escaping @MainActor () async throws -> Void) {
    begin(act) { [weak self] in
      do {
        try await run()
      } catch let needed as PermissionNeeded {
        self?.asking = Asking(needed: needed, run: run)
      }
    }
  }

  /// `allow` signs the reader in again, and then it's done after all.
  fileprivate func allow(
    _ asking: Asking, _ allow: @escaping @MainActor ([String]) async throws -> Bool
  ) {
    begin(asking.needed.act) {
      if try await allow(asking.needed.features) { try await asking.run() }
    }
  }

  private func begin(_ act: PublicAct, _ run: @escaping @MainActor () async throws -> Void) {
    guard !isBusy else { return }
    isBusy = true
    Task {
      do {
        try await run()
      } catch SkyreaderError.signedOut {
        // Which says so.
        await library.sync()
      } catch {
        problem = Self.explain(error, act)
      }
      isBusy = false
    }
  }

  private static func explain(_ error: any Error, _ act: PublicAct) -> String? {
    switch error {
    case let error as ASWebAuthenticationSessionError where error.code == .canceledLogin:
      return nil
    case let error as Session.Failure: return error.errorDescription
    case is PermissionNeeded: return "Skyreader still doesn’t have permission for that."
    case SkyreaderError.http(status: 409, message: "linkblog_deleted"):
      return "You deleted your linkblog. You can bring it back on skyreader.app."
    case is AlreadyOnLinkblog:
      return "It’s on your linkblog already, so this wasn’t posted. Remove that one first."
    case let error as URLError where ![.timedOut, .networkConnectionLost].contains(error.code):
      return "Couldn’t reach Skyreader. Check your connection."
    case SkyreaderError.http(let status, _) where status < 500: break
    default:
      // The answer was lost, or Skyreader had none from the reader's account.
      switch act {
      case .bluesky:
        return "Skyreader can’t tell if it was posted. Look on Bluesky before you try again."
      case .margin:
        return "Skyreader can’t tell if that was changed. Look on Margin before you try again."
      case .recommend, .linkblog: break
      }
    }
    return switch act {
    case .recommend: "Couldn’t change your recommendation. Please try again."
    case .linkblog: "Couldn’t change your linkblog. Please try again."
    case .bluesky: "Couldn’t post to Bluesky. Please try again."
    case .margin: "Couldn’t change that on Margin. Please try again."
    }
  }
}

extension View {
  /// Asks for permissions, and says what went wrong, over this view.
  func publicActs(_ acts: PublicActs) -> some View { modifier(PublicActsAlerts(acts: acts)) }
}

private struct PublicActsAlerts: ViewModifier {
  @Bindable var acts: PublicActs
  @Environment(Session.self) private var session
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession

  func body(content: Content) -> some View {
    content
      .alert(
        "Skyreader needs your permission", isPresented: isShown(\.asking), presenting: acts.asking
      ) { asking in
        Button("Not now", role: .cancel) {}
        Button("Continue") {
          acts.allow(asking) { features in
            try await session.allow(features) { page in
              try await webAuthenticationSession.authenticate(
                using: page, callbackURLScheme: SignInCallback.scheme)
            }
          }
        }
      } message: {
        Text(
          "To \(purpose($0.needed.act)), sign in once more and allow it. You’ll come straight back here."
        )
      }
      .alert("That didn’t work", isPresented: isShown(\.problem), presenting: acts.problem) { _ in
      } message: {
        Text($0)
      }
  }

  private func purpose(_ act: PublicAct) -> String {
    switch act {
    case .recommend: "recommend things"
    case .linkblog: "change your linkblog"
    case .bluesky: "post to Bluesky"
    case .margin: "change what’s public on Margin"
    }
  }

  private func isShown<Value>(
    _ value: ReferenceWritableKeyPath<PublicActs, Value?>
  ) -> Binding<Bool> {
    Binding {
      acts[keyPath: value] != nil
    } set: {
      if !$0 { acts[keyPath: value] = nil }
    }
  }
}
