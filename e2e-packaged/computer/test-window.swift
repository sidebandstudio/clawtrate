// The window the computer check's bot uses on a GitHub-hosted Mac (check.ts, and the packaged
// walk's this Mac phase): by default it covers the part of the main screen from 250 to 550
// thousandths across and 350 to 500 down, above other windows; with a place, that part instead,
// at the ordinary level. It takes the keyboard and writes one JSON line for what reaches it, to the
// file named first: a click, each key's characters and its release, a scroll, each step of a drag
// and the button's release. "ready" once it is in front.
//
//   test-window <log file> [<left> <top> <right> <bottom>, in thousandths]

import AppKit

let logPath = CommandLine.arguments[1]
FileManager.default.createFile(atPath: logPath, contents: nil)
let log = FileHandle(forWritingAtPath: logPath)!

func record(_ event: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
    log.write(data)
    log.write(Data([0x0A]))
}

final class Pad: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        record(["kind": "click", "clicks": event.clickCount])
    }
    override func mouseDragged(with event: NSEvent) {
        record(["kind": "drag"])
    }
    override func mouseUp(with event: NSEvent) {
        record(["kind": "up"])
    }
    override func keyDown(with event: NSEvent) {
        record(["kind": "text", "text": event.characters ?? ""])
    }
    override func keyUp(with event: NSEvent) {
        record(["kind": "key-up"])
    }
    override func scrollWheel(with event: NSEvent) {
        record(["kind": "scroll", "dy": event.scrollingDeltaY])
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.systemTeal.setFill()
        dirtyRect.fill()
    }
}

final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let screen = NSScreen.screens[0].frame
// AppKit counts up from the bottom; the check counts down from the top.
let place = CommandLine.arguments.dropFirst(2).compactMap { Double($0) }.map { $0 / 1000 }
let (left, top, right, bottom) = place.count == 4
    ? (place[0], place[1], place[2], place[3])
    : (0.25, 0.35, 0.55, 0.5)
let rect = NSRect(
    x: screen.minX + screen.width * left,
    y: screen.minY + screen.height * (1 - bottom),
    width: screen.width * (right - left),
    height: screen.height * (bottom - top))
let window = KeyWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
// Above other windows by default; at the ordinary level when placed, so the helper reads it as the
// window under the point and not as an overlay it looks through.
window.level = place.count == 4 ? .normal : .floating
let pad = Pad(frame: NSRect(origin: .zero, size: rect.size))
window.contentView = pad
window.makeKeyAndOrderFront(nil)
window.makeFirstResponder(pad)
app.activate(ignoringOtherApps: true)
record(["kind": "ready"])
app.run()
