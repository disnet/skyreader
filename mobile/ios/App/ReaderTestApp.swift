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
  @State private var counts: [String: Int] = [:]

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
      .onChange(of: path, initial: true) {
        for text in ReaderText.all { counts[text.id] = Library.reading(text.id).highlights.count }
      }
      .navigationTitle("Reader Test")
      .navigationDestination(for: ReaderText.self) { ReaderScreen(text: $0) }
    }
  }

  private func summary(of text: ReaderText) -> String {
    let count = counts[text.id] ?? 0
    return "\(text.kind) · \(count == 1 ? "1 highlight" : "\(count) highlights")"
  }
}
