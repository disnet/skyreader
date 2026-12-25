import Foundation

/// The backend. A debug build can choose; a release is always production.
enum Server: String, CaseIterable, Codable {
  case production, staging, local

  var url: URL {
    switch self {
    case .production: URL(string: "https://api.skyreader.app")!
    case .staging: URL(string: "https://api-staging.skyreader.app")!
    // scripts/dev-local.sh, from the simulator.
    case .local: URL(string: "http://127.0.0.1:8787")!
    }
  }
}
