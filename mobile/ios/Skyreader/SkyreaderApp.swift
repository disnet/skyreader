import SwiftUI
import UIKit

@main
struct SkyreaderApp: App {
  @State private var session = Session()
  @Environment(\.scenePhase) private var scenePhase

  var body: some Scene {
    WindowGroup {
      Group {
        switch session.state {
        case .signedOut: SignInView()
        case .signedIn(let reader): LibraryScreen(reader: reader).id(reader.id)
        }
      }
      .environment(session)
      #if DEBUG
        .preferredColorScheme(CommandLine.arguments.contains("--dark") ? .dark : nil)
      #endif
    }
    .onChange(of: scenePhase) {
      guard case .signedIn(let reader) = session.state else { return }
      switch scenePhase {
      case .active:
        Task {
          await reader.library.sync()
          await reader.library.fetchForOffline()
        }
      // What was just done should be there for the next device picked up.
      case .background:
        let time = BackgroundTime()
        Task {
          await reader.library.sync()
          time.end()
        }
      default: break
      }
    }
  }
}

/// A little longer to run once the app has left the screen, given back when it's done or
/// the system wants it.
@MainActor
private final class BackgroundTime {
  private var id = UIBackgroundTaskIdentifier.invalid

  init() {
    id = UIApplication.shared.beginBackgroundTask { self.end() }
  }

  func end() {
    guard id != .invalid else { return }
    UIApplication.shared.endBackgroundTask(id)
    id = .invalid
  }
}
