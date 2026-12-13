import ExpoModulesCore
import UIKit

/// Whether this device has a camera the system's camera picker can open (`src/host/pickers.ts`,
/// docs/decisions.md, The iOS app). The Simulator has none. `expo-image-picker` opens the camera
/// picker without asking, and UIKit refuses an unavailable source with an exception that ends the
/// app, so the app asks here first and says so instead. Asked on the main queue, as UIKit is.
public final class ClawtrateCameraModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateCamera")

    AsyncFunction("available") { () -> Bool in
      return UIImagePickerController.isSourceTypeAvailable(.camera)
    }
    .runOnQueue(DispatchQueue.main)

    View(ClawtrateScannerView.self) {
      Events("onCode", "onScanFailed")
    }
  }
}
