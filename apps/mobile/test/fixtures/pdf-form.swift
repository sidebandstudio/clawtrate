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
let preview = readOnlyPDF(at: url) { false }!
let shown = fields(preview)
print("read-only fields", shown.map { $0.isReadOnly }, shown.first?.widgetStringValue ?? "")

// Stop after inspection begins, before all fields are prepared.
var inspected = false
let cancelled = readOnlyPDF(at: url) {
  defer { inspected = true }
  return inspected
}
print("cancelled", cancelled == nil)
let text = directory.appendingPathComponent("example.txt")
print("non-PDF skipped", readOnlyPDF(at: text) { fatalError("unexpected PDF inspection") } == nil)

let exported = try Data(contentsOf: url)
print("original bytes", exported == original)
print("original fields", fields(PDFDocument(data: exported)!).map { $0.isReadOnly })
