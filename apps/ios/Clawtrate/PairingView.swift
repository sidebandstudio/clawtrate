import ClawtrateKit
import SwiftUI

/// Joins an engine with the one-time code made on the computer.
struct PairingView: View {
  let core: any Core
  @State private var code = ""
  @State private var problem: String?
  @State private var joining = false
  @FocusState private var focused: Bool

  var body: some View {
    ScrollView {
      VStack(spacing: Theme.space4) {
        Text("Connect to your computer")
          .font(Theme.font(28, .semibold, relativeTo: .largeTitle))
          .multilineTextAlignment(.center)
        Text("Make a code in Clawtrate on your computer: Settings, Machines, Connect a phone.")
          .foregroundStyle(Theme.muted)
          .multilineTextAlignment(.center)
        TextField("Setup code", text: $code)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .textContentType(.oneTimeCode)
          .submitLabel(.go)
          .focused($focused)
          .onSubmit(connect)
          .padding(.horizontal, Theme.space4)
          .frame(minHeight: 48)
          .background(Theme.code, in: .rect(cornerRadius: Theme.radiusMd))
          .accessibilityIdentifier("setup-code")
        if let problem {
          Label(problem, systemImage: "exclamationmark.triangle")
            .foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        Button(action: connect) {
          Text(joining ? "Connecting…" : "Connect")
            .font(Theme.font(17, .semibold))
            .frame(maxWidth: .infinity, minHeight: 48)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .foregroundStyle(Theme.accentOn)
        .disabled(code.trimmingCharacters(in: .whitespaces).isEmpty || joining)
      }
      .frame(maxWidth: 360)
      .padding(Theme.space4)
      .frame(maxWidth: .infinity)
    }
    .scrollBounceBehavior(.basedOnSize)
    .defaultScrollAnchor(.center)
    .onAppear { focused = true }
  }

  private func connect() {
    guard !joining else { return }
    joining = true
    problem = nil
    Task {
      defer { joining = false }
      do { try await core.pair(code: code) } catch { problem = error.localizedDescription }
    }
  }
}

#Preview {
  PairingView(core: StandInCore(paired: false))
}
