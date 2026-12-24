import SwiftUI

@main
struct ReaderTestApp: App {
  init() {
    if CommandLine.arguments.contains("--reset") { Library.reset() }
  }

  var body: some Scene {
    WindowGroup { LibraryScreen() }
  }
}

struct LibraryScreen: View {
  @State private var path: [ReaderText] = []

  var body: some View {
    NavigationStack(path: $path) {
      List(ReaderText.all) { text in
        NavigationLink(value: text) {
          VStack(alignment: .leading, spacing: 2) {
            Text(text.title)
            Text(summary(of: text)).font(.subheadline).foregroundStyle(.secondary)
          }
        }
      }
      .navigationTitle("Reader Test")
      .navigationDestination(for: ReaderText.self) { ReaderScreen(text: $0) }
    }
  }

  private func summary(of text: ReaderText) -> String {
    let count = Library.reading(text.id).highlights.count
    return "\(text.kind) · \(count == 1 ? "1 highlight" : "\(count) highlights")"
  }
}
