import Foundation
import UniformTypeIdentifiers

func pastedWords(_ strings: [String], names: [String]) -> String {
  let filenames = Set(names.flatMap { [$0, ($0 as NSString).deletingPathExtension] })
  return strings.compactMap { string in
    let words = string.replacingOccurrences(of: "\u{FFFC}", with: "")
    let lines = words.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
    let metadata = lines.allSatisfy { line in
      if line.isEmpty || filenames.contains((line as NSString).lastPathComponent) { return true }
      if line.range(of: #"(?i)^(https?|data|blob|file):\S+$"#, options: .regularExpression) != nil {
        return true
      }
      return !line.contains(where: \.isWhitespace)
        && UTType(filenameExtension: (line as NSString).pathExtension)?.conforms(to: .image) == true
    }
    return metadata ? nil : words
  }.joined(separator: "\n")
}
