// The window the computer check's bot uses on a GitHub-hosted Mac (check.ts): it covers the part
// of the main screen from 250 to 550 thousandths across and 350 to 500 down, takes the keyboard,
// and writes one JSON line for what reaches it, to the file named first: a click, each key's
// characters, a scroll, each step of a drag and the button's release. "ready" once it is in front.
//
//   test-window <log file>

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
let rect = NSRect(
    x: screen.minX + screen.width * 0.25,
    y: screen.minY + screen.height * (1 - 0.5),
    width: screen.width * 0.30,
    height: screen.height * 0.15)
let window = KeyWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
window.level = .floating
let pad = Pad(frame: NSRect(origin: .zero, size: rect.size))
window.contentView = pad
window.makeKeyAndOrderFront(nil)
window.makeFirstResponder(pad)
app.activate(ignoringOtherApps: true)
record(["kind": "ready"])
app.run()
