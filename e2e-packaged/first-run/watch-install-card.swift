import Foundation
import Vision

// Sample the app window on the hosted Mac independently of System Events.
let bounds = CommandLine.arguments[1]
let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
let frame = directory.appendingPathComponent("install-watch-frame.png")
let evidence = URL(fileURLWithPath: CommandLine.arguments[3])
let interval = 0.25

while true {
    let started = Date()
    let capture = Process()
    capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-R", bounds, frame.path]
    try capture.run()
    capture.waitUntilExit()
    let captured = Date()

    if capture.terminationStatus == 0 {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesCPUOnly = true
        request.regionOfInterest = CGRect(x: 0.12, y: 0.15, width: 0.76, height: 0.75)
        try VNImageRequestHandler(url: frame).perform([request])

        let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            .joined(separator: " ").lowercased()
        let held = text.contains("still running")
        if held {
            try FileManager.default.copyItem(at: frame, to: evidence)
        }
        let at = Int(captured.timeIntervalSince1970 * 1000)
        FileHandle.standardOutput.write(Data("\(at) \(held ? "held" : "clear")\n".utf8))
        if held { break }
    }

    Thread.sleep(forTimeInterval: max(0, interval - Date().timeIntervalSince(started)))
}
