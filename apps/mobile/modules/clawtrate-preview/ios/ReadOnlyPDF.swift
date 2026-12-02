import Foundation
import PDFKit

final class PreviewPreparation {
  // PDFKit cannot interrupt a parser already inside a page read. Leave a worker for the next
  // file even if two cancelled previews are still unwinding inside PDFKit.
  private static let parserLimit = 2
  private let parserSlots = DispatchSemaphore(value: parserLimit)
  let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = parserLimit + 1
    queue.qualityOfService = .userInitiated
    return queue
  }()

  /// An eligible file uses Quick Look when PDFKit can't read it or its parsers are occupied.
  func prepare(at url: URL, canPreview: () -> Bool, cancelled: () -> Bool)
    -> (supported: Bool, document: PDFDocument?) {
    guard canPreview() else { return (false, nil) }
    guard url.pathExtension.lowercased() == "pdf",
      parserSlots.wait(timeout: .now()) == .success else { return (true, nil) }
    defer { parserSlots.signal() }
    return (true, readOnlyPDF(at: url, cancelled: cancelled))
  }

  /// The reader changes only the in-memory document. Share reads the original file at `url`.
  private func readOnlyPDF(at url: URL, cancelled: () -> Bool) -> PDFDocument? {
    guard !cancelled(), let document = PDFDocument(url: url), !cancelled(), !document.isLocked
    else { return nil }
    let count = document.pageCount
    guard count > 0 else { return nil }
    for index in 0..<count {
      guard !cancelled(), let page = document.page(at: index) else { return nil }
      for annotation in page.annotations {
        guard !cancelled() else { return nil }
        if annotation.value(forAnnotationKey: .subtype) as? PDFAnnotationSubtype == .widget {
          annotation.isReadOnly = true
        }
      }
    }
    return document
  }
}
