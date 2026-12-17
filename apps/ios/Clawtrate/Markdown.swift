import SwiftUI

/// A reply's Markdown, in blocks: `AttributedString` does the inline parts (bold, italics, code,
/// links), and this splits out what it draws as plain runs: headings, lists, code blocks, tables.
enum MarkdownBlock: Hashable {
  case paragraph(String)
  case heading(String)
  case bullet(String)
  case code(String)
  case table([[String]])

  static func parse(_ text: String) -> [MarkdownBlock] {
    var blocks: [MarkdownBlock] = []
    var paragraph: [Substring] = []
    var code: [Substring]?
    var table: [[String]] = []

    func flush() {
      if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))) }
      paragraph = []
      if !table.isEmpty { blocks.append(.table(table)) }
      table = []
    }

    for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("```") {
        if let open = code {
          blocks.append(.code(open.joined(separator: "\n")))
          code = nil
        } else {
          flush()
          code = []
        }
      } else if code != nil {
        code?.append(line)
      } else if trimmed.hasPrefix("|") {
        if !paragraph.isEmpty { flush() }
        let cells = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "|"))
          .split(separator: "|", omittingEmptySubsequences: false)
          .map { $0.trimmingCharacters(in: .whitespaces) }
        // The row under the header is only dashes.
        if !cells.allSatisfy({ $0.allSatisfy { "-: ".contains($0) } }) { table.append(cells) }
      } else if trimmed.isEmpty {
        flush()
      } else if trimmed.hasPrefix("#") {
        flush()
        blocks.append(.heading(String(trimmed.drop { $0 == "#" }).trimmingCharacters(in: .whitespaces)))
      } else if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") {
        flush()
        blocks.append(.bullet(String(trimmed.dropFirst(2))))
      } else {
        if !table.isEmpty { flush() }
        paragraph.append(line)
      }
    }
    // A reply still streaming can end inside its code block: draw what has come.
    if let open = code { blocks.append(.code(open.joined(separator: "\n"))) }
    flush()
    return blocks
  }
}

struct MarkdownText: View {
  let blocks: [MarkdownBlock]

  init(_ text: String) {
    blocks = MarkdownBlock.parse(text)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Theme.space3) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        switch block {
        case .paragraph(let text):
          Text(inline(text))
        case .heading(let text):
          Text(inline(text)).font(Theme.font(20, .semibold, relativeTo: .title3))
            .accessibilityAddTraits(.isHeader)
        case .bullet(let text):
          HStack(alignment: .firstTextBaseline, spacing: Theme.space2) {
            Text("•").foregroundStyle(Theme.muted).accessibilityHidden(true)
            Text(inline(text))
          }
        case .code(let text):
          ScrollView(.horizontal) {
            Text(text).font(Theme.mono).padding(Theme.space3).fixedSize()
          }
          .scrollIndicators(.hidden)
          .background(Theme.code, in: .rect(cornerRadius: Theme.radiusSm))
        case .table(let rows):
          ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: Theme.space4, verticalSpacing: Theme.space2) {
              ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                GridRow {
                  ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                    Text(inline(cell))
                      .font(Theme.font(15, index == 0 ? .semibold : .regular, relativeTo: .subheadline))
                      .fixedSize()
                  }
                }
                if index == 0 { Divider() }
              }
            }
            .padding(Theme.space3)
          }
          .scrollIndicators(.hidden)
          .background(Theme.code, in: .rect(cornerRadius: Theme.radiusSm))
        }
      }
    }
  }

  private func inline(_ text: String) -> AttributedString {
    (try? AttributedString(
      markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
  }
}

#Preview {
  ScrollView {
    MarkdownText(
      """
      ## A heading
      Some **bold** and *italic* words with `code`.
      - one
      - two
      ```
      let x = 1 // a long line that runs past the edge of the screen and scrolls sideways
      ```
      | A | B |
      | --- | --- |
      | 1 | 2 |
      """
    )
    .padding()
  }
}
