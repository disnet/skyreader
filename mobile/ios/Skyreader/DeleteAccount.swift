import SkyreaderKit
import SwiftUI

/// Says what goes and what stays, and wants a word typed, as on the web: nothing comes back.
struct DeleteAccount: View {
  private static let word = "DELETE"

  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @State private var typed = ""
  @State private var isDeleting = false
  @State private var problem: String?

  private var isConfirmed: Bool {
    typed.trimmingCharacters(in: .whitespaces).uppercased() == Self.word
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(
            "Your subscriptions, saves, files, highlights and notes will be deleted from Skyreader and from this phone. This can’t be undone."
          )
          Text("If you’re a Supporter, that ends now too, and you won’t be charged again.")
          Link(
            "Export a copy first",
            destination: URL(string: "https://skyreader.app/settings/library")!)
        }
        Section {
          Text(
            "What’s in your Atmosphere account stays there: anything you made public, and your private space. To take down your linkblog’s posts too, delete it on skyreader.app first."
          )
          Link(
            "What’s kept where",
            destination: URL(string: "https://docs.skyreader.app/your-data/#deleting-your-account")!
          )
        }
        Section {
          TextField(Self.word, text: $typed)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .submitLabel(.done)
            .disabled(isDeleting)
            .accessibilityLabel("Type \(Self.word) to continue")
            .accessibilityIdentifier("delete-word")
          Button(isDeleting ? "Deleting…" : "Delete account", role: .destructive, action: delete)
            .disabled(!isConfirmed || isDeleting)
            .accessibilityIdentifier("delete-account")
        } header: {
          Text("Type \(Self.word) to continue").textCase(nil)
        } footer: {
          if let problem { Text(problem).foregroundStyle(.red) }
        }
      }
      .navigationTitle("Delete your account?")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }.disabled(isDeleting)
        }
      }
    }
    .interactiveDismissDisabled(isDeleting)
  }

  private func delete() {
    isDeleting = true
    problem = nil
    Task {
      defer { isDeleting = false }
      do {
        try await session.deleteAccount()
        dismiss()
      } catch {
        let message = Self.message(for: error)
        problem = message
        AccessibilityNotification.Announcement(message).post()
      }
    }
  }

  private static func message(for error: any Error) -> String {
    switch error {
    case SkyreaderError.http(_, SkyreaderClient.billingFailed):
      "Your Supporter plan couldn’t be ended, so your account wasn’t deleted. Cancel it on skyreader.app, or try again in a few minutes."
    case SkyreaderError.http(_, SkyreaderClient.planEnded):
      "Your Supporter plan has ended, but your account couldn’t be deleted yet. Try again in a few minutes."
    case SkyreaderError.signedOut:
      "You’ve been signed out. Sign in again to delete your account."
    case let error as URLError where [.timedOut, .networkConnectionLost].contains(error.code):
      "Skyreader didn’t answer, so your account may not be deleted yet. Try again."
    default: "Your account couldn’t be deleted. Check your connection and try again."
    }
  }
}
