import SkyreaderKit
import SwiftUI

/// "Edit details": what Skyreader has down for a save, put right by the reader.
struct DetailsEditor: View {
  let save: Save
  let finish: ([String: JSONValue]) -> Void
  @State private var details: SaveDetails
  /// As it was when this opened, whatever a sync brings meanwhile.
  @State private var old: SaveDetails
  @Environment(\.dismiss) private var dismiss

  init(save: Save, finish: @escaping ([String: JSONValue]) -> Void) {
    self.save = save
    self.finish = finish
    _old = State(initialValue: SaveDetails(save))
    _details = State(initialValue: SaveDetails(save))
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("Title") {
          TextField("Title", text: $details.title, axis: .vertical)
            .accessibilityIdentifier("details-title")
        }
        Section {
          TextField("Author", text: $details.author)
        } header: {
          Text(save.kind == .article ? "Author" : "Authors")
        } footer: {
          Text("Separate several with a semicolon.")
        }
        Section {
          Toggle(
            "Published",
            isOn: .init(
              get: { details.published != nil },
              set: { details.published = $0 ? old.published ?? SaveDetails.today() : nil }))
          if let published = details.published {
            DatePicker(
              "Day", selection: .init(get: { published }, set: { details.published = $0 }),
              displayedComponents: .date
            )
            // A day is kept as midday in UTC, so that it's the same one everywhere.
            .environment(\.timeZone, .gmt)
          }
        }
        Section("Summary") {
          TextField("Summary", text: $details.description, axis: .vertical).lineLimit(3...8)
        }
      }
      .navigationTitle("Edit details")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            let changes = details.changes(from: old)
            if !changes.isEmpty { finish(changes) }
            dismiss()
          }
          .disabled(!details.isValid(from: old))
        }
      }
    }
    .interactiveDismissDisabled(details != old)
  }
}

/// A day after today.
struct DayPicker: View {
  let choose: (Date) -> Void
  @State private var day = Self.tomorrow
  @Environment(\.dismiss) private var dismiss

  private static var tomorrow: Date {
    let today = Calendar.current.startOfDay(for: .now)
    return Calendar.current.date(byAdding: .day, value: 1, to: today) ?? .now
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        DatePicker(
          "Come back on", selection: $day, in: Self.tomorrow..., displayedComponents: .date
        )
        .datePickerStyle(.graphical).padding(.horizontal)
      }
      .navigationTitle("Come back to this")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Set") {
            choose(Calendar.current.startOfDay(for: day))
            dismiss()
          }
        }
      }
    }
    .presentationDetents([.medium, .large])
  }
}
