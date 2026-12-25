import SwiftUI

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
    }
    .onChange(of: scenePhase) {
      guard scenePhase == .active, case .signedIn(let reader) = session.state else { return }
      Task { await reader.library.sync() }
    }
  }
}
