import Foundation
import PDFKit

/// Work on the preview document alone. Share always reads the original file at `url`.
func readOnlyPDF(at url: URL, cancelled: () -> Bool) -> PDFDocument? {
  guard url.pathExtension.lowercased() == "pdf", !cancelled(),
    let document = PDFDocument(url: url), !document.isLocked else { return nil }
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
