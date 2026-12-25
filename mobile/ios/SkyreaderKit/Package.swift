// swift-tools-version:6.0
import PackageDescription

// What the iPhone app does that isn't a screen: talking to Skyreader, the library kept on
// the phone, and sync. Foundation and SQLite only, so `swift test` runs on Linux too.
let package = Package(
  name: "SkyreaderKit",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "SkyreaderKit", targets: ["SkyreaderKit"])],
  targets: [
    .target(
      name: "SkyreaderKit",
      dependencies: [.target(name: "CSQLite", condition: .when(platforms: [.linux]))]),
    // Apple's platforms come with a SQLite3 module; Linux needs libsqlite3-dev.
    .systemLibrary(name: "CSQLite", providers: [.apt(["libsqlite3-dev"])]),
    .testTarget(name: "SkyreaderKitTests", dependencies: ["SkyreaderKit"]),
  ]
)
