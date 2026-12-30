import SwiftUI
import UIKit

@main
struct SkyreaderApp: App {
  @State private var session = Session()
  @Environment(\.scenePhase) private var scenePhase
  @AppStorage(AppColors.key) private var colors = AppColors.automatic

  var body: some Scene {
    WindowGroup {
      Group {
        switch session.state {
        case .signedOut: SignInView()
        case .signedIn(let reader): LibraryScreen(reader: reader).id(reader.id)
        }
      }
      .environment(session)
      .preferredColorScheme(scheme)
    }
    .onChange(of: scenePhase) {
      guard case .signedIn(let reader) = session.state else { return }
      switch scenePhase {
      case .active:
        Task { await reader.library.learnBacking() }
        Task {
          await session.settleDeletion()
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

  private var scheme: ColorScheme? {
    #if DEBUG
      if CommandLine.arguments.contains("--dark") { return .dark }
    #endif
    return colors.scheme
  }
}

/// Light or dark, for the whole app, if the reader would rather it didn't follow the phone.
enum AppColors: String, CaseIterable {
  case automatic, light, dark
  static let key = "colors"

  var scheme: ColorScheme? {
    switch self {
    case .automatic: nil
    case .light: .light
    case .dark: .dark
    }
  }
}

/// A little longer to run once the app has left the screen, given back when it's done or
/// the system wants it.
@MainActor
final class BackgroundTime {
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
