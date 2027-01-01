import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Images pasted into the composer (`src/host/pickers.ts`, docs/decisions.md, The iOS app).
/// React Native's multiline field (`RCTUITextView`) pastes text only: with an image alone on the
/// pasteboard its edit menu has no Paste and Command+V does nothing. While JavaScript listens for
/// `onPaste`, which the composer does only while its field is focused, Paste is offered for
/// images too. Paste copies each image into the app's cache, hands the copies over and inserts
/// only the accompanying words. Without a listener or an image, the field's own paste runs unchanged.
///
/// The pasteboard is read only inside `paste:`, the person's own Paste or Command+V, so iOS asks
/// nothing. `hasImages`, asked as the edit menu is built, reads no content. Universal Clipboard's
/// images come the same way, fetched by iOS as they are read. Everything runs on the main queue.
public final class ClawtratePasteModule: Module {
  fileprivate static weak var current: ClawtratePasteModule?
  fileprivate static var listening = false

  public func definition() -> ModuleDefinition {
    Name("ClawtratePaste")
    Events("onPaste")

    OnCreate {
      Self.current = self
      DispatchQueue.main.async { _ = Self.installed }
    }
    OnStartObserving {
      DispatchQueue.main.async { Self.listening = true }
    }
    OnStopObserving {
      DispatchQueue.main.async { Self.listening = false }
    }
  }

  private static let installed: Void = {
    guard let field = NSClassFromString("RCTUITextView") else { return }
    let paste = #selector(UIResponderStandardEditActions.paste(_:))
    let canPerform = #selector(UIResponder.canPerformAction(_:withSender:))

    typealias Paste = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    if let method = class_getInstanceMethod(field, paste) {
      let previous = unsafeBitCast(method_getImplementation(method), to: Paste.self)
      let block: @convention(block) (AnyObject, AnyObject?) -> Void = { view, sender in
        if let field = view as? UITextView, ClawtratePasteModule.takeImages(field) { return }
        previous(view, paste, sender)
      }
      ClawtratePasteModule.replace(field, method, imp_implementationWithBlock(block))
    }

    typealias CanPerform = @convention(c) (AnyObject, Selector, Selector, AnyObject?) -> Bool
    if let method = class_getInstanceMethod(field, canPerform) {
      let previous = unsafeBitCast(method_getImplementation(method), to: CanPerform.self)
      let block: @convention(block) (AnyObject, Selector, AnyObject?) -> Bool = {
        view, action, sender in
        previous(view, canPerform, action, sender)
          || (action == paste && ClawtratePasteModule.listening
            && UIPasteboard.general.hasImages)
      }
      ClawtratePasteModule.replace(field, method, imp_implementationWithBlock(block))
    }
  }()

  /// Overrides the method on the field's own class only, whichever class it was inherited from.
  private static func replace(_ field: AnyClass, _ method: Method, _ imp: IMP) {
    if !class_addMethod(field, method_getName(method), imp, method_getTypeEncoding(method)) {
      method_setImplementation(method, imp)
    }
  }

  /// Forms every bot reads, kept as they are; any other image goes as the JPEG made of it, as
  /// Photos hands over a HEIC photo.
  private static let kept: [UTType] = [.png, .jpeg, .gif, .webP]

  /// Copies the pasteboard's images and hands them over; false when this paste isn't for images.
  private static func takeImages(_ field: UITextView) -> Bool {
    let board = UIPasteboard.general
    guard listening, let module = current, board.hasImages else { return false }
    let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Pasted", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var files: [[String: String]] = []
    var unread = 0
    for index in 0..<board.numberOfItems {
      let item = IndexSet(integer: index)
      let images = (board.types(forItemSet: item)?.first ?? [])
        .compactMap { UTType($0) }
        .filter { $0.conforms(to: .image) }
      guard let first = images.first else { continue }
      var form = images.first(where: { kept.contains($0) }) ?? first
      guard var data = board.data(forPasteboardType: form.identifier, inItemSet: item)?.first
      else {
        unread += 1
        continue
      }
      if !kept.contains(form) {
        guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 1) else {
          unread += 1
          continue
        }
        data = jpeg
        form = .jpeg
      }
      let ending = form.preferredFilenameExtension ?? "png"
      let copy = folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(ending)
      do {
        try data.write(to: copy)
      } catch {
        unread += 1
        continue
      }
      files.append([
        "uri": copy.absoluteString,
        "name": files.isEmpty ? "Pasted image.\(ending)" : "Pasted image \(files.count + 1).\(ending)",
        "mimeType": form.preferredMIMEType ?? "image/png",
      ])
    }
    let names = board.itemProviders
      .filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
      .compactMap(\.suggestedName)
    let words = pastedWords(board.strings ?? [], names: names)
    if !words.isEmpty { field.insertText(words) }
    module.sendEvent("onPaste", ["files": files, "unread": unread])
    return true
  }
}
