import ClawtrateKit
import SwiftUI

@main
struct ClawtrateApp: App {
  // shortcut: every launch runs on the stand-in until BridgeCore is wired in, the next step of
  // #3251. Then `-standInCore`, which the scheme's Run and the checks pass, will choose it.
  @State private var core = StandInCore(paired: !CommandLine.arguments.contains("-unpaired"))

  init() {
    Theme.registerFonts()
  }

  var body: some Scene {
    WindowGroup {
      RootView(core: core)
    }
  }
}

/// Pairing until an engine is joined, then the bots and the open task. One split view serves every
/// width: it is a stack with the system's swipe-back on a phone or a folded Duo, and the list
/// beside the conversation on an open Duo or an iPad. The open task, its draft and where it was
/// scrolled live here, so they survive the change from one to the other.
struct RootView: View {
  let core: any Core
  @State private var selection: String?
  @State private var kept = Kept()

  var body: some View {
    Group {
      if core.connection == .unpaired {
        PairingView(core: core)
      } else {
        NavigationSplitView {
          HomeView(core: core, selection: $selection)
        } detail: {
          if let key = selection {
            ConversationView(
              core: core, taskKey: key, task: core.bots.lazy.flatMap(\.tasks).first { $0.id == key },
              kept: kept)
            .id(key)
          } else {
            Text("Open a task to see its conversation here.")
              .font(Theme.body).foregroundStyle(Theme.faint)
              .multilineTextAlignment(.center).padding()
          }
        }
        .navigationSplitViewStyle(.balanced)
        // Here, not in the task's screen: a new posture rebuilds that screen, and the task stays open.
        .onChange(of: selection) {
          guard let key = selection else { return }
          kept.opening = signposter.beginInterval("Open task")
          core.open(taskKey: key)
        }
      }
    }
    .font(Theme.body)
    .foregroundStyle(Theme.text)
    .tint(Theme.accent)
  }
}

#Preview("Home") {
  RootView(core: StandInCore(paired: true))
}

#Preview("Pairing") {
  RootView(core: StandInCore(paired: false))
}
