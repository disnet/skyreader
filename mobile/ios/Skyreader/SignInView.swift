import AuthenticationServices
import SkyreaderKit
import SwiftUI

struct SignInView: View {
  @Environment(Session.self) private var session
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @AppStorage("handle") private var handle = ""
  #if DEBUG
    @AppStorage("server") private var server = Server.staging
  #else
    private let server = Server.production
  #endif
  @State private var isSigningIn = false
  @State private var problem: String?

  private var canSignIn: Bool {
    !isSigningIn && !handle.trimmingCharacters(in: .whitespaces).isEmpty
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        VStack(alignment: .leading, spacing: 8) {
          Text("Skyreader").font(.largeTitle.bold())
          Text(
            session.hasDeletedAccount
              ? "Your Skyreader account is being deleted. It takes a few minutes."
              : session.hasEnded
                ? "You’ve been signed out. What you saved is still on this phone."
                : "All you’ve saved, with you wherever you read."
          )
          .foregroundStyle(.secondary)
        }
        VStack(alignment: .leading, spacing: 12) {
          Text("Your handle").font(.subheadline.weight(.medium))
          TextField("alice.bsky.social", text: $handle)
            .textFieldStyle(.roundedBorder)
            .textContentType(.username)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .keyboardType(.URL)
            .submitLabel(.go)
            .onSubmit(signIn)
            .accessibilityLabel("Your handle")
          Button(action: signIn) {
            Text(isSigningIn ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.large)
          .disabled(!canSignIn)
          if let problem {
            Text(problem).font(.subheadline).foregroundStyle(.red)
          }
          Text("Use your Bluesky account, or any other Atmosphere account.")
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        #if DEBUG
          Picker("Server", selection: $server) {
            ForEach(Server.allCases, id: \.self) { Text($0.rawValue.capitalized) }
          }
          .pickerStyle(.segmented)
        #endif
      }
      .padding(24)
      .frame(maxWidth: 440)
      .frame(maxWidth: .infinity)
      .padding(.top, 60)
    }
    .scrollBounceBehavior(.basedOnSize)
  }

  private func signIn() {
    guard canSignIn else { return }
    isSigningIn = true
    problem = nil
    Task {
      defer { isSigningIn = false }
      do {
        try await session.signIn(handle: handle, server: server) { page in
          try await webAuthenticationSession.authenticate(
            using: page, callbackURLScheme: SignInCallback.scheme)
        }
      } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
        // They closed the page.
      } catch SkyreaderError.http(_, let message?) {
        problem = message
      } catch is URLError {
        problem = "Couldn’t reach Skyreader. Check your connection."
      } catch let error as Session.Failure {
        problem = error.errorDescription
      } catch {
        problem = "Signing in didn’t work. Please try again."
      }
    }
  }
}
