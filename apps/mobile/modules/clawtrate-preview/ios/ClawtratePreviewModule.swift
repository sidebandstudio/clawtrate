import ExpoModulesCore
import QuickLook
import QuickLookThumbnailing
import UniformTypeIdentifiers
import UIKit

public final class ClawtratePreviewModule: Module {
  private weak var active: PreviewNavigationController?
  private var activeID: String?

  public func definition() -> ModuleDefinition {
    Name("ClawtratePreview")

    AsyncFunction("sweep") { () -> Void in
      try? FileManager.default.removeItem(at: PreviewCopy.root)
    }.runOnQueue(.main)

    AsyncFunction("open") { (id: String, name: String, base64: String, promise: Promise) in
      guard self.activeID == nil else { return promise.resolve("busy") }
      guard let presenter = self.appContext?.utilities?.currentViewController(),
        presenter.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive,
        presenter.presentedViewController == nil,
        !presenter.isBeingPresented, !presenter.isBeingDismissed
      else { return promise.resolve("no-screen") }
      guard Self.supports(name) else { return promise.resolve("unsupported") }
      guard let copy = try? PreviewCopy(name: name, base64: base64) else {
        return promise.resolve("failed")
      }
      guard QLPreviewController.canPreview(copy.url as NSURL) else {
        return promise.resolve("unsupported")
      }
      let preview = DocumentController(copy: copy)
      let navigation = PreviewNavigationController(rootViewController: preview)
      navigation.modalPresentationStyle = .fullScreen
      navigation.onEnd = { [weak self] shown in
        copy.remove()
        self?.activeID = nil
        promise.resolve(shown ? "closed" : "no-screen")
      }
      preview.closePreview = { [weak navigation] in navigation?.close() }
      self.activeID = id
      self.active = navigation
      presenter.present(navigation, animated: true) { [weak navigation] in
        navigation?.didPresent()
      }
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (id: String) in
      if self.activeID == id { self.active?.close() }
    }.runOnQueue(.main)

    AsyncFunction("thumbnail") { (name: String, base64: String, promise: Promise) in
      guard let type = UTType(filenameExtension: (name as NSString).pathExtension.lowercased()),
        type == .pdf || (type.conforms(to: .image) && type != .svg),
        let copy = try? PreviewCopy(name: name, base64: base64)
      else { return promise.resolve(nil) }
      let request = QLThumbnailGenerator.Request(
        fileAt: copy.url, size: CGSize(width: 44, height: 44),
        scale: 2, representationTypes: .thumbnail
      )
      QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { result, _ in
        copy.remove()
        let png = result?.uiImage.pngData()?.base64EncodedString()
        promise.resolve(png)
      }
    }
  }

  private static func supports(_ name: String) -> Bool {
    let ext = (name as NSString).pathExtension.lowercased()
    if ["html", "htm", "xhtml", "shtml", "webarchive", "svg"].contains(ext) { return false }
    if ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "keynote", "key",
        "rtf", "csv", "pdf"].contains(ext) { return true }
    guard let type = UTType(filenameExtension: ext) else { return false }
    return type != .html && type != .svg && (type.conforms(to: .text) || type.conforms(to: .image))
  }
}

private final class PreviewCopy {
  static let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("clawtrate-preview", isDirectory: true)
  let folder: URL
  let url: URL

  init(name: String, base64: String) throws {
    // JS uses core's cleaned name. The native module accepts a single name and bytes, never a URL.
    guard !name.isEmpty, name != ".", name != "..",
      !name.contains("/"), !name.contains("\\"),
      name.range(of: #"[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]"#, options: .regularExpression) == nil,
      let data = Data(base64Encoded: base64)
    else { throw CocoaError(.fileWriteInvalidFileName) }

    folder = Self.root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    url = folder.appendingPathComponent(name, isDirectory: false)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try data.write(to: url, options: .atomic)
    } catch {
      remove()
      throw error
    }
  }

  func remove() {
    try? FileManager.default.removeItem(at: folder)
  }

  deinit { remove() }
}

private final class DocumentController: QLPreviewController, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate {
  let copy: PreviewCopy
  var closePreview: (() -> Void)?

  init(copy: PreviewCopy) {
    self.copy = copy
    super.init(nibName: nil, bundle: nil)
    dataSource = self
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidLoad() {
    super.viewDidLoad()
    let close = UIBarButtonItem(title: "Close", style: .plain, target: self, action: #selector(closeTapped))
    close.accessibilityIdentifier = "document-preview-close"
    navigationItem.leftBarButtonItem = close
  }

  @objc private func closeTapped() { closePreview?() }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
    copy.url as NSURL
  }

  func previewController(
    _ controller: QLPreviewController, editingModeFor previewItem: any QLPreviewItem
  ) -> QLPreviewItemEditingMode {
    // Markup edits the temporary copy. Save in the chat still reads the original bytes.
    .updateContents
  }

  func previewController(
    _ controller: QLPreviewController, didUpdateContentsOf item: any QLPreviewItem
  ) {
    controller.refreshCurrentPreviewItem()
  }

  func previewController(
    _ controller: QLPreviewController, didSaveEditedCopyOf item: any QLPreviewItem,
    at editedURL: URL
  ) {
    // If Quick Look couldn't write in place, keep using the preview's own copy.
    controller.refreshCurrentPreviewItem()
  }

  func previewController(
    _ controller: QLPreviewController, shouldOpen url: URL, for item: any QLPreviewItem
  ) -> Bool { false }
}

private final class PreviewNavigationController: UINavigationController {
  var onEnd: ((Bool) -> Void)?
  private var shown = false
  private var closing = false

  func didPresent() {
    shown = true
    if closing { presentingViewController?.dismiss(animated: true) }
  }

  func close() {
    if closing { return }
    closing = true
    if shown { presentingViewController?.dismiss(animated: true) }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    // Quick Look may cover the preview with Share or Markup.
    if isBeingDismissed || presentingViewController == nil {
      let end = onEnd
      onEnd = nil
      end?(shown)
    }
  }

  deinit {
    let end = onEnd
    let wasShown = shown
    DispatchQueue.main.async { end?(wasShown) }
  }
}
