import Foundation
import Vision

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.regionOfInterest = CGRect(x: 0, y: 0, width: 0.30, height: 0.16)
request.usesCPUOnly = true
let frame = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: frame, options: [:]).perform([request])
let labels = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    .flatMap { $0.split(whereSeparator: \.isNewline) }
    .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
if labels.contains("connected") {
    print("Connected")
} else if labels.contains(where: { $0.hasPrefix("reconnecting") || $0.hasPrefix("restarting openclaw") }) {
    print("Reconnecting")
}
