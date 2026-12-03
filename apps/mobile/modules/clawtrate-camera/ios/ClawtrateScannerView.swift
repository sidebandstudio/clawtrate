import AVFoundation
import ExpoModulesCore
import UIKit

/// The setup screen mounts this only after camera access is granted. It receives QR strings
/// from AVFoundation; it takes no photos and keeps no frames.
final class ClawtrateScannerView: ExpoView, AVCaptureMetadataOutputObjectsDelegate {
  let onCode = EventDispatcher()
  let onScanFailed = EventDispatcher()

  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "dev.clawtrate.mobile.scanner")
  private lazy var preview = AVCaptureVideoPreviewLayer(session: session)
  // Accessed only on the capture queue.
  private var configured = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    preview.videoGravity = .resizeAspectFill
    layer.addSublayer(preview)
    clipsToBounds = true
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    preview.frame = bounds
    guard let connection = preview.connection, connection.isVideoOrientationSupported else {
      return
    }
    switch window?.windowScene?.interfaceOrientation {
    case .landscapeLeft: connection.videoOrientation = .landscapeLeft
    case .landscapeRight: connection.videoOrientation = .landscapeRight
    case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
    default: connection.videoOrientation = .portrait
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let visible = window != nil
    queue.async { [self] in
      if visible {
        if !configured {
          configured = configure()
          guard configured else {
            DispatchQueue.main.async { [weak self] in
              guard let self, self.window != nil else { return }
              self.onScanFailed([:])
            }
            return
          }
          DispatchQueue.main.async { [weak self] in self?.setNeedsLayout() }
        }
        session.startRunning()
      } else {
        session.stopRunning()
      }
    }
  }

  private func configure() -> Bool {
    guard let camera = AVCaptureDevice.default(
      .builtInWideAngleCamera, for: .video, position: .back
    ) ?? AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: camera),
      session.canAddInput(input)
    else { return false }

    let output = AVCaptureMetadataOutput()
    session.beginConfiguration()
    defer { session.commitConfiguration() }
    session.addInput(input)
    guard session.canAddOutput(output) else {
      session.removeInput(input)
      return false
    }
    session.addOutput(output)
    guard output.availableMetadataObjectTypes.contains(.qr) else {
      session.removeOutput(output)
      session.removeInput(input)
      return false
    }
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    return true
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    guard window != nil, UIApplication.shared.applicationState == .active else { return }
    let count = metadataObjects.count
    // An ambiguous frame carries no payload to JavaScript.
    guard count == 1 else {
      if count > 1 { onCode(["count": count]) }
      return
    }
    let code = metadataObjects.first as? AVMetadataMachineReadableCodeObject
    onCode(["count": 1, "value": code?.stringValue ?? ""])
  }
}
