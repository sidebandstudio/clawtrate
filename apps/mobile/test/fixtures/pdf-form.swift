// Run with the native reader to exercise real PDFKit form fields.
let form = PDFDocument()
for (index, type) in [PDFAnnotationWidgetSubtype.text, .button].enumerated() {
  let page = PDFPage()
  page.setBounds(CGRect(x: 0, y: 0, width: 300, height: 200), for: .mediaBox)
  let field = PDFAnnotation(bounds: CGRect(x: 20, y: 20, width: 100, height: 24),
                            forType: .widget, withProperties: nil)
  field.widgetFieldType = type
  field.fieldName = "field-\(index)"
  if type == .text { field.widgetStringValue = "Original value" }
  page.addAnnotation(field)
  form.insert(page, at: index)
}
let original = form.dataRepresentation()!
let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let url = directory.appendingPathComponent("form.PDF")
try original.write(to: url)
func fields(_ pdf: PDFDocument) -> [PDFAnnotation] {
  (0..<pdf.pageCount).flatMap { pdf.page(at: $0)!.annotations }
}
let files = PreviewPreparation()
let preview = files.prepare(at: url, canPreview: { true }, cancelled: { false }).document!
let shown = fields(preview)
print("read-only fields", shown.map { $0.isReadOnly }, shown.first?.widgetStringValue ?? "")

// Stop after inspection begins, before all fields are prepared.
var inspected = false
let cancelled = files.prepare(at: url, canPreview: { true }) {
  defer { inspected = true }
  return inspected
}
print("cancelled", cancelled.document == nil)
let text = directory.appendingPathComponent("example.txt")
let plain = files.prepare(at: text, canPreview: { true }) { fatalError("unexpected PDF inspection") }
print("non-PDF skipped", plain.supported && plain.document == nil)
var inspectedDeniedFile = false
let denied = files.prepare(at: url, canPreview: { false }) {
  inspectedDeniedFile = true
  return false
}
print("ineligible PDF skipped", !denied.supported && denied.document == nil && !inspectedDeniedFile)

let exported = try Data(contentsOf: url)
print("original bytes", exported == original)
print("original fields", fields(PDFDocument(data: exported)!).map { $0.isReadOnly })

// Suspend two reads at a point where cancellation cannot interrupt them, then open another file.
func opensWhileCancelledReadsFinish() -> Bool {
  let entered = DispatchSemaphore(value: 0)
  let release = DispatchSemaphore(value: 0)
  defer {
    release.signal()
    release.signal()
    files.queue.waitUntilAllOperationsAreFinished()
  }
  for _ in 0..<2 {
    let operation = BlockOperation()
    operation.addExecutionBlock { [weak operation] in
      guard let operation else { return }
      _ = files.prepare(at: url, canPreview: { true }) {
        entered.signal()
        release.wait()
        return operation.isCancelled
      }
    }
    files.queue.addOperation(operation)
    let started = entered.wait(timeout: .now() + 3) == .success
    operation.cancel()
    guard started else { return false }
  }
  let opened = DispatchSemaphore(value: 0)
  files.queue.addOperation {
    var inspected = false
    let check = {
      inspected = true
      return true
    }
    let next = files.prepare(at: text, canPreview: { true }, cancelled: check)
    let pdf = files.prepare(at: url, canPreview: { true }, cancelled: check)
    if next.supported && next.document == nil && pdf.supported && pdf.document == nil && !inspected {
      opened.signal()
    }
  }
  return opened.wait(timeout: .now() + 3) == .success
}
print("opened during cancellation", opensWhileCancelledReadsFinish())
let nextPDF = files.prepare(at: url, canPreview: { true }, cancelled: { false })
print("parser available again", nextPDF.document != nil)
