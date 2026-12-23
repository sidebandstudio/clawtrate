import ExpoModulesCore
import UIKit

/// Takes away an alert React Native's `Alert` put up, which JavaScript has no way to close
/// (`src/join-requests.ts`). React Native shows each alert from a window of its own, over the
/// app's, and hides that window once a button is pressed (`RCTAlertController` in 0.88.1). The
/// alert is found by its title and message, and its window goes with it the same way.
public final class ClawtrateAlertsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateAlerts")

    /// Whether such an alert was up and has gone. One on its way up or already going is left alone.
    AsyncFunction("close") { (title: String, message: String, promise: Promise) in
      let windows = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap { $0.windows }
      // Above the app's own window only: that one is never hidden.
      for window in windows where window.windowLevel > .normal {
        guard let alert = window.rootViewController?.presentedViewController as? UIAlertController,
          alert.title == title, alert.message == message,
          !alert.isBeingPresented, !alert.isBeingDismissed
        else { continue }
        alert.dismiss(animated: true) {
          window.isHidden = true
          window.windowScene = nil
          promise.resolve(true)
        }
        return
      }
      promise.resolve(false)
    }.runOnQueue(.main)
  }
}
