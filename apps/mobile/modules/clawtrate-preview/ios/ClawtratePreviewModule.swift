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

    AsyncFunction("open") { (id: String, name: String, base64: String, time: String?, promise: Promise) in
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
      let preview = DocumentController(copy: copy, time: time)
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
      presenter.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak navigation] in
        navigation?.didPresent()
        preview.focusControls()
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
  let size: Int

  init(name: String, base64: String) throws {
    // JS uses core's cleaned name. The native module accepts a single name and bytes, never a URL.
    guard !name.isEmpty, name != ".", name != "..",
      !name.contains("/"), !name.contains("\\"),
      name.range(of: #"[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]"#, options: .regularExpression) == nil,
      let data = Data(base64Encoded: base64)
    else { throw CocoaError(.fileWriteInvalidFileName) }

    folder = Self.root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    url = folder.appendingPathComponent(name, isDirectory: false)
    size = data.count
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try data.write(to: url, options: [.atomic, .completeFileProtection])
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

private final class DocumentItem: NSObject, QLPreviewItem {
  let previewItemURL: URL?
  let previewItemTitle: String?

  init(url: URL) {
    previewItemURL = url
    let type = UTType(filenameExtension: url.pathExtension.lowercased())
    if type == .pdf { previewItemTitle = "PDF" }
    else if type?.conforms(to: .image) == true { previewItemTitle = "Picture" }
    else if type?.conforms(to: .text) == true { previewItemTitle = "Text" }
    else { previewItemTitle = "Document" }
  }
}

private final class DocumentController: QLPreviewController, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate {
  let copy: PreviewCopy
  let item: DocumentItem
  let time: String?
  var closePreview: (() -> Void)?

  init(copy: PreviewCopy, time: String?) {
    self.copy = copy
    self.item = DocumentItem(url: copy.url)
    self.time = time
    super.init(nibName: nil, bundle: nil)
    dataSource = self
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidLoad() {
    super.viewDidLoad()
    edgesForExtendedLayout = []
    let close = UIBarButtonItem(title: "Close", style: .plain, target: self, action: #selector(closeTapped))
    close.accessibilityIdentifier = "document-preview-close"
    navigationItem.leftBarButtonItem = close
    let info = UIBarButtonItem(image: UIImage(systemName: "info.circle"), style: .plain,
                               target: self, action: #selector(showInfo))
    info.accessibilityLabel = "File information"
    info.accessibilityIdentifier = "document-preview-info"
    navigationItem.rightBarButtonItems = (navigationItem.rightBarButtonItems ?? []) + [info]
  }

  @objc private func closeTapped() { closePreview?() }

  func focusControls() {
    UIAccessibility.post(notification: .screenChanged, argument: navigationItem.leftBarButtonItem)
  }

  override func accessibilityPerformEscape() -> Bool {
    closeTapped()
    return true
  }

  @objc private func showInfo() {
    let size = ByteCountFormatter.string(fromByteCount: Int64(copy.size), countStyle: .file)
    let details = [copy.url.lastPathComponent, size, time].compactMap { $0 }.joined(separator: "\n")
    let info = UIAlertController(title: "File information", message: details, preferredStyle: .alert)
    info.addAction(UIAlertAction(title: "Done", style: .default))
    present(info, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
    item
  }

  func previewController(
    _ controller: QLPreviewController, editingModeFor previewItem: any QLPreviewItem
  ) -> QLPreviewItemEditingMode {
    // Closing erases the copy, so nothing drawn on it would be kept.
    .disabled
  }

  func previewController(
    _ controller: QLPreviewController, shouldOpen url: URL, for item: any QLPreviewItem
  ) -> Bool { false }
}

private final class PreviewNavigationController: UINavigationController {
  var onEnd: ((Bool) -> Void)?
  private var shown = false
  private var closing = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let appearance = UINavigationBarAppearance()
    appearance.configureWithOpaqueBackground()
    appearance.backgroundColor = .systemBackground
    navigationBar.standardAppearance = appearance
    navigationBar.scrollEdgeAppearance = appearance
  }

  func didPresent() {
    shown = true
    if closing { dismissPreview() }
  }

  func close() {
    if closing { return }
    closing = true
    if shown { dismissPreview() }
  }

  private func dismissPreview() {
    presentingViewController?.dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    // Quick Look may cover the preview with Share.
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
