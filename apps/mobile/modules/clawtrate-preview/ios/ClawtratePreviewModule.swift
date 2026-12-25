import ExpoModulesCore
import PDFKit
import QuickLook
import QuickLookThumbnailing
import UniformTypeIdentifiers
import UIKit

public final class ClawtratePreviewModule: Module {
  private weak var active: PreviewNavigationController?
  private var activeID: String?
  private var preparing: (operation: BlockOperation, promise: Promise)?
  private let files = PreviewPreparation()
  // Both thumbnail functions run here, so a cancel always finds a request made before it.
  private let thumbnailQueue = DispatchQueue(label: "clawtrate.preview.thumbnails", qos: .userInitiated)
  private var thumbnails: [String: QLThumbnailGenerator.Request] = [:]

  public func definition() -> ModuleDefinition {
    Name("ClawtratePreview")

    AsyncFunction("sweep") { () -> Void in
      try? FileManager.default.removeItem(at: PreviewCopy.root)
    }.runOnQueue(.main)

    AsyncFunction("open") { (id: String, name: String, base64: String, time: String?, promise: Promise) in
      guard self.activeID == nil else { return promise.resolve("busy") }
      guard let presenter = self.presenter() else { return promise.resolve("no-screen") }
      guard Self.supports(name) else { return promise.resolve("unsupported") }

      let operation = BlockOperation()
      self.activeID = id
      self.preparing = (operation, promise)
      operation.addExecutionBlock { [weak operation, weak presenter] in
        guard let operation, !operation.isCancelled else { return }
        let copy = try? PreviewCopy(name: name, base64: base64)
        let preview = copy.map { copy in
          self.files.prepare(at: copy.url, canPreview: {
            DispatchQueue.main.sync {
              !operation.isCancelled && QLPreviewController.canPreview(copy.url as NSURL)
            }
          }, cancelled: { operation.isCancelled })
        }
        DispatchQueue.main.async {
          guard self.preparing?.operation === operation else { return }
          self.preparing = nil
          guard let copy, let preview else {
            self.activeID = nil
            return promise.resolve("failed")
          }
          guard let presenter, self.presenter() === presenter else {
            self.activeID = nil
            return promise.resolve("no-screen")
          }
          guard preview.supported else {
            self.activeID = nil
            return promise.resolve("unsupported")
          }
          self.present(copy, document: preview.document, time: time, from: presenter, promise: promise)
        }
      }
      self.files.queue.addOperation(operation)
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (id: String) in
      guard self.activeID == id else { return }
      if let loading = self.preparing {
        self.preparing = nil
        self.activeID = nil
        loading.operation.cancel()
        loading.promise.resolve("closed")
      } else {
        self.active?.close()
      }
    }.runOnQueue(.main)

    AsyncFunction("picturePixels") { (base64: String, mime: String) -> Int in
      PictureBudget.pixels(base64, mime: mime)
    }

    AsyncFunction("thumbnail") { (id: String, name: String, base64: String, promise: Promise) in
      guard let type = UTType(filenameExtension: (name as NSString).pathExtension.lowercased()),
        type == .pdf || (type.conforms(to: .image) && type != .svg),
        let copy = try? PreviewCopy(name: name, base64: base64)
      else { return promise.resolve(nil) }
      let request = QLThumbnailGenerator.Request(
        fileAt: copy.url, size: CGSize(width: 44, height: 44),
        scale: 2, representationTypes: .thumbnail
      )
      self.thumbnails[id] = request
      // A cancelled request ends here too, with no image.
      QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { result, _ in
        self.thumbnailQueue.async { self.thumbnails[id] = nil }
        copy.remove()
        let png = result?.uiImage.pngData()?.base64EncodedString()
        promise.resolve(png)
      }
    }.runOnQueue(thumbnailQueue)

    AsyncFunction("cancelThumbnail") { (id: String) in
      guard let request = self.thumbnails.removeValue(forKey: id) else { return }
      QLThumbnailGenerator.shared.cancel(request)
    }.runOnQueue(thumbnailQueue)
  }

  private func presenter() -> UIViewController? {
    guard let presenter = appContext?.utilities?.currentViewController(),
      presenter.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive,
      presenter.presentedViewController == nil, !presenter.isBeingPresented, !presenter.isBeingDismissed
    else { return nil }
    return presenter
  }

  private func present(_ copy: PreviewCopy, document: PDFDocument?, time: String?,
                       from presenter: UIViewController, promise: Promise) {
    let reader: UIViewController
    if let document {
      reader = PDFReaderController(document: document)
    } else {
      reader = DocumentController(copy: copy)
    }
    let navigation = PreviewNavigationController(rootViewController: reader)
    navigation.modalPresentationStyle = .fullScreen
    navigation.onEnd = { [weak self] shown in
      self?.activeID = nil
      promise.resolve(shown ? "closed" : "no-screen")
    }
    navigation.installControls(for: reader, copy: copy, time: time)
    active = navigation
    presenter.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak navigation] in
      navigation?.didPresent()
      UIAccessibility.post(notification: .screenChanged, argument: reader.navigationItem.leftBarButtonItem)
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
  let item: DocumentItem

  init(copy: PreviewCopy) {
    self.item = DocumentItem(url: copy.url)
    super.init(nibName: nil, bundle: nil)
    dataSource = self
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidLoad() {
    super.viewDidLoad()
    edgesForExtendedLayout = []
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

private final class PDFReaderController: UIViewController, PDFViewDelegate {
  private let pdf = PDFView()

  init(document: PDFDocument) {
    super.init(nibName: nil, bundle: nil)
    title = "PDF"
    pdf.displayMode = .singlePageContinuous
    pdf.displayDirection = .vertical
    pdf.pageBreakMargins = UIEdgeInsets(top: 0, left: 0, bottom: 4, right: 0)
    pdf.document = document
    pdf.delegate = self
    pdf.isFindInteractionEnabled = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidLoad() {
    super.viewDidLoad()
    edgesForExtendedLayout = []
    view.backgroundColor = .systemBackground
    pdf.backgroundColor = .systemBackground
    view.addSubview(pdf)
    let find = UIBarButtonItem(barButtonSystemItem: .search, target: self, action: #selector(findText))
    let share = UIBarButtonItem(barButtonSystemItem: .action, target: self, action: #selector(shareFile(_:)))
    share.accessibilityLabel = "Share"
    toolbarItems = [find, UIBarButtonItem(systemItem: .flexibleSpace), share]
    navigationController?.setToolbarHidden(false, animated: false)
    NotificationCenter.default.addObserver(self, selector: #selector(scaleChanged),
                                           name: .PDFViewScaleChanged, object: pdf)
  }

  @objc private func scaleChanged() { view.setNeedsLayout() }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let bounds = view.safeAreaLayoutGuide.layoutFrame
    guard bounds.width > 0, bounds.height > 0 else { return }
    if pdf.bounds.width != bounds.width {
      pdf.frame = bounds
      pdf.autoScales = true
      pdf.layoutIfNeeded()
    }
    // PDFKit centers a short document vertically. Give it only the height of its
    // pages at the current zoom, up to the full viewport for scrolling.
    if let pages = pdf.documentView {
      let height = ceil(pdf.convert(pages.bounds, from: pages).height)
      if height > 0 {
        pdf.frame = CGRect(origin: bounds.origin,
                           size: CGSize(width: bounds.width, height: min(height, bounds.height)))
      }
    }
  }

  @objc private func findText() {
    pdf.findInteraction.presentFindNavigator(showingReplace: false)
  }

  @objc private func shareFile(_ sender: UIBarButtonItem) {
    guard let copy = (navigationController as? PreviewNavigationController)?.previewCopy else { return }
    let sheet = UIActivityViewController(activityItems: [copy.url], applicationActivities: nil)
    // The activity can still need the file when a gateway change closes the reader.
    sheet.completionWithItemsHandler = { [copy] _, _, _, _ in withExtendedLifetime(copy) {} }
    sheet.popoverPresentationController?.barButtonItem = sender
    present(sheet, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  // Keep links in a handed-over file from opening another app.
  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {}
}

private final class PreviewNavigationController: UINavigationController {
  var onEnd: ((Bool) -> Void)?
  private(set) var previewCopy: PreviewCopy?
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

  func installControls(for reader: UIViewController, copy: PreviewCopy, time: String?) {
    previewCopy = copy
    reader.loadViewIfNeeded()
    let close = UIBarButtonItem(title: "Close", style: .plain, target: self, action: #selector(close))
    close.accessibilityIdentifier = "document-preview-close"
    reader.navigationItem.leftBarButtonItem = close
    let info = UIBarButtonItem(image: UIImage(systemName: "info.circle"), primaryAction: UIAction {
      [weak reader, weak copy] _ in
      guard let copy else { return }
      let size = ByteCountFormatter.string(fromByteCount: Int64(copy.size), countStyle: .file)
      let details = [copy.url.lastPathComponent, size, time].compactMap { $0 }.joined(separator: "\n")
      let alert = UIAlertController(title: "File information", message: details, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Done", style: .default))
      reader?.present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
    })
    info.accessibilityLabel = "File information"
    info.accessibilityIdentifier = "document-preview-info"
    reader.navigationItem.rightBarButtonItems = (reader.navigationItem.rightBarButtonItems ?? []) + [info]
  }

  override func accessibilityPerformEscape() -> Bool {
    close()
    return true
  }

  func didPresent() {
    shown = true
    if closing { dismissPreview() }
  }

  @objc func close() {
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
      previewCopy = nil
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
