// The bot's hands and eyes on this Mac: the few things only native code can do,
// for the app's computer node (packages/core/src/node/computer-node.ts), which
// decides everything else. Spawned by the app, so macOS asks for, and counts,
// Screen Recording and Accessibility as the app's. One JSON request per line
// on stdin, one JSON answer per line on stdout, in order:
//
//   {"id":1,"op":"status"}    -> {"screen":b,"accessibility":b,"postEvent":b,"desktop":"unlocked"|"locked"|"unknown"}
//   {"id":2,"op":"ask"}       -> macOS's Screen Recording prompt, then {"screen":b}
//   {"id":3,"op":"displays"}  -> [{"id","x","y","width","height","sourceWidth","sourceHeight"}]
//   {"id":4,"op":"capture","display":n,"width":w,"height":h,"format":"jpeg"|"png","quality":q,"exclude":[pid]}
//                             -> {"base64"}, with every window of the excluded processes left out
//   {"id":6,"op":"cursor"}    -> {"x","y"}
//   {"id":7,"op":"post","use":u,"exclude":[pid],"event":{...}}
//                             -> {"refused":null|"stopped"|"locked"|"unknown"|"own-window"|"own-focus"|"unchecked"}
//   {"id":8,"op":"release","events":[...]} -> {}: only events that let go (up, keyup, a text up)
//   {"id":9,"op":"stop","use":u} -> {}; answered at once, and that use's posts are refused from then on
//
// A post is one event, and it is checked just before it is posted, every time: that its use was
// not stopped, that the screen is unlocked, and that it cannot land on an excluded process (the
// window and the Accessibility element under a pointer event's point, the scroll's at the
// cursor; the app keys go to, by
// Accessibility's focused application, for a key or a character going down). A lookup that
// fails refuses ("unchecked"): it never counts as finding nothing. A capture is refused while
// the screen is locked. It serves only the app that started
// it: its parent process, checked once at start by code signature (`callerAllowed`), never by a
// name or a path; any other caller gets "caller-refused" for every request. A failure answers
// {"id","error":"<words>"}. Nothing is written anywhere; the only state kept is the stopped uses.
//
// Capture, the console's lock state and the input events are ported from OpenClaw's macOS
// app (ScreenSnapshotService.swift, MacDesktopAvailabilityPlatform.swift,
// ComputerScreenActionExecutor.swift at v2026.10.6), under its licence:
//
//   MIT License
//
//   Copyright (c) 2026 OpenClaw Foundation
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import IOKit
import Security
@preconcurrency import ScreenCaptureKit

/// The uses stopped, set by `stop` on the reading thread and read before every post. A later post
/// never clears one; the oldest is let go past 64, far more than one app's uses that can still call.
final class StoppedUses: @unchecked Sendable {
    private let lock = NSLock()
    private var uses: [String] = []
    func add(_ use: String) {
        lock.lock()
        if !uses.contains(use) { uses.append(use) }
        if uses.count > 64 { uses.removeFirst(uses.count - 64) }
        lock.unlock()
    }
    func contains(_ use: String) -> Bool { lock.lock(); defer { lock.unlock() }; return uses.contains(use) }
}

struct Failure: Error { let words: String }

let stoppedUses = StoppedUses()

/// The process each key or character that went down was posted to, by the key or the character:
/// its release goes there too. Posts run on the work queue and releases on the reading thread.
final class KeyTargets: @unchecked Sendable {
    private let lock = NSLock()
    private var pids: [String: pid_t] = [:]
    func set(_ key: String, _ pid: pid_t) { lock.lock(); pids[key] = pid; lock.unlock() }
    func take(_ key: String) -> pid_t? { lock.lock(); defer { lock.unlock() }; return pids.removeValue(forKey: key) }
}

let keyTargets = KeyTargets()

/// A key or a character by what it is, for `keyTargets`: a key by its code, a character by itself.
func keyName(_ event: [String: Any]) -> String {
    event["type"] as? String == "text" ? "text:\((event["text"] as? String) ?? "")" : "key:\((event["key"] as? Int) ?? -1)"
}

/// The app this helper serves: packaging/config.ts signs it into this bundle id's Contents/Helpers.
let appIdentifier = "dev.clawtrate.desktop"

/// The code signing requirement the parent must meet. A shipped helper is signed with the app's
/// Developer ID, so its own team is the app's: the parent must be that team's `appIdentifier`,
/// anchored at Apple. A helper with no team (ad hoc, a development build) serves no one. The proof
/// build (`-D CLAWTRATE_COMPUTER_PROOF`, made only by .github/workflows/computer.yml and
/// first-run.yml's this-mac job for their own ad-hoc packaged apps; packaging/config.ts
/// `computerBuild` never passes it) asks for the identifier alone.
func parentRequirement() -> String? {
    #if CLAWTRATE_COMPUTER_PROOF
    return "identifier \"\(appIdentifier)\""
    #else
    var me: SecCode?
    var staticMe: SecStaticCode?
    var info: CFDictionary?
    guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
          SecCodeCopyStaticCode(me, [], &staticMe) == errSecSuccess, let staticMe,
          SecCodeCopySigningInformation(staticMe, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
          == errSecSuccess,
          let team = (info as NSDictionary?)?[kSecCodeInfoTeamIdentifier as String] as? String,
          team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil
    else { return nil }
    return "anchor apple generic and identifier \"\(appIdentifier)\" and certificate leaf[subject.OU] = \"\(team)\""
    #endif
}

/// Whether the process that started this one meets `parentRequirement`, read once, at start. A
/// parent that ends leaves this helper to launchd (pid 1), which never passes; stdin closing then
/// ends it.
func callerAllowed() -> Bool {
    let parent = getppid()
    guard parent > 1, let text = parentRequirement() else { return false }
    var requirement: SecRequirement?
    var guest: SecCode?
    guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement,
          SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: parent] as CFDictionary, [], &guest)
          == errSecSuccess, let guest,
          SecCodeCheckValidity(guest, [], requirement) == errSecSuccess
    else { return false }
    // The pid checked is still this helper's parent.
    return getppid() == parent
}

let serving = callerAllowed()
let output = FileHandle.standardOutput
let outputLock = NSLock()

func answer(_ id: Any, _ body: [String: Any]) {
    var line = body
    line["id"] = id
    guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
    outputLock.lock()
    output.write(data)
    output.write(Data([0x0A]))
    outputLock.unlock()
}

// The console session, as OpenClaw reads it: one console user, this one, logged in and not locked.
func desktopState() -> String {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    guard root != 0 else { return "unknown" }
    defer { IOObjectRelease(root) }
    guard let users = IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, nil, 0)?
        .takeRetainedValue() as? [[String: Any]]
    else { return "unknown" }
    func boolean(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }
    let console = users.filter { boolean($0["kCGSSessionOnConsoleKey"]) == true }
    guard console.count == 1, let user = console.first,
          let consoleUID = user["kCGSSessionUserIDKey"] as? NSNumber,
          let loggedIn = boolean(user["kCGSessionLoginDoneKey"])
    else { return "unknown" }
    let uid = getuid()
    guard loggedIn, consoleUID.uint32Value == uid, uid != 0 else { return "locked" }
    guard let value = user["CGSSessionScreenIsLocked"] else { return "unlocked" }
    guard let locked = boolean(value) else { return "unknown" }
    return locked ? "locked" : "unlocked"
}

func status() -> [String: Any] {
    [
        "screen": CGPreflightScreenCaptureAccess(),
        "accessibility": AXIsProcessTrusted(),
        "postEvent": CGPreflightPostEventAccess(),
        "desktop": desktopState(),
    ]
}

func sortedDisplays() async throws -> [SCDisplay] {
    try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        .displays.sorted { $0.displayID < $1.displayID }
}

func displays() async throws -> [[String: Any]] {
    try await sortedDisplays().map { display in
        let bounds = CGDisplayBounds(display.displayID)
        return [
            "id": Int(display.displayID),
            "x": bounds.origin.x, "y": bounds.origin.y,
            "width": bounds.width, "height": bounds.height,
            "sourceWidth": display.width, "sourceHeight": display.height,
        ]
    }
}

/// One frame of a stream, for macOS 13, which has no SCScreenshotManager.
final class OneFrame: NSObject, SCStreamOutput, @unchecked Sendable {
    private var continuation: CheckedContinuation<CGImage, Error>?
    private let lock = NSLock()
    init(_ continuation: CheckedContinuation<CGImage, Error>) { self.continuation = continuation }
    func finish(_ result: Result<CGImage, Error>) {
        lock.lock()
        let pending = continuation
        continuation = nil
        lock.unlock()
        pending?.resume(with: result)
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pixels = buffer.imageBuffer else { return }
        var image: CGImage?
        let ciImage = CIImage(cvPixelBuffer: pixels)
        image = CIContext().createCGImage(ciImage, from: ciImage.extent)
        if let image { finish(.success(image)) }
    }
}

func captureImage(_ filter: SCContentFilter, _ config: SCStreamConfiguration) async throws -> CGImage {
    if #available(macOS 14.0, *) {
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    var output: OneFrame?
    let image = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<CGImage, Error>) in
        let frame = OneFrame(continuation)
        output = frame
        do {
            try stream.addStreamOutput(frame, type: .screen, sampleHandlerQueue: .global())
            stream.startCapture { error in if let error { frame.finish(.failure(error)) } }
        } catch {
            frame.finish(.failure(error))
        }
    }
    _ = output
    try? await stream.stopCapture()
    return image
}

func capture(_ request: [String: Any]) async throws -> [String: Any] {
    guard let id = request["display"] as? Int, let width = request["width"] as? Int,
          let height = request["height"] as? Int, width > 0, height > 0
    else { throw Failure(words: "invalid capture") }
    let desktop = desktopState()
    guard desktop == "unlocked" else { throw Failure(words: desktop) }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { Int($0.displayID) == id }) else {
        throw Failure(words: "display changed")
    }
    // Only what may be in it: the windows listed now of every process but the app's. A window of
    // the app's shown after this list (the pill, one being brought up) is in no list, so it can
    // never be in the frame; excluding the app instead would miss it whenever the app had no
    // window on screen when the list was made. A list that can't be made refuses the capture.
    let exclude = Set((request["exclude"] as? [Int]) ?? [])
    let shown = content.windows.filter { window in
        guard let owner = window.owningApplication else { return false }
        return !exclude.contains(Int(owner.processID))
    }
    let filter = SCContentFilter(display: display, including: shown)
    let config = SCStreamConfiguration()
    config.width = width
    config.height = height
    config.showsCursor = true
    let image = try await captureImage(filter, config)
    let bitmap = NSBitmapImageRep(cgImage: image)
    let png = (request["format"] as? String) == "png"
    let quality = min(1.0, max(0.05, (request["quality"] as? Double) ?? 0.72))
    guard let data = bitmap.representation(
        using: png ? .png : .jpeg,
        properties: png ? [:] : [.compressionFactor: quality])
    else { throw Failure(words: "encode failed") }
    return ["base64": data.base64EncodedString(), "width": image.width, "height": image.height]
}

func cursor() -> [String: Any] {
    let point = CGEvent(source: nil)?.location ?? .zero
    return ["x": point.x, "y": point.y]
}

// Posting. Each event is built before it is posted, as OpenClaw's executor does.

func flags(_ value: Any?) -> CGEventFlags {
    CGEventFlags(rawValue: UInt64((value as? Int) ?? 0))
}

func mouse(_ type: CGEventType, _ event: [String: Any]) throws -> CGEvent {
    let point = CGPoint(x: (event["x"] as? Double) ?? 0, y: (event["y"] as? Double) ?? 0)
    let button: CGMouseButton = switch event["button"] as? String {
    case "right": .right
    case "middle": .center
    default: .left
    }
    guard let made = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { throw Failure(words: "Failed to synthesize input event") }
    if let clicks = event["clicks"] as? Int, clicks > 1 {
        made.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    }
    let held = flags(event["flags"])
    if !held.isEmpty { made.flags = held }
    return made
}

func build(_ event: [String: Any]) throws -> CGEvent {
    let button = event["button"] as? String
    switch event["type"] as? String {
    case "move": return try mouse(.mouseMoved, event)
    case "drag": return try mouse(.leftMouseDragged, event)
    case "down":
        return try mouse(button == "right" ? .rightMouseDown : button == "middle" ? .otherMouseDown : .leftMouseDown, event)
    case "up":
        return try mouse(button == "right" ? .rightMouseUp : button == "middle" ? .otherMouseUp : .leftMouseUp, event)
    case "scroll":
        guard let made = CGEvent(
            scrollWheelEvent2Source: nil, units: .line, wheelCount: 2,
            wheel1: Int32((event["dy"] as? Int) ?? 0), wheel2: Int32((event["dx"] as? Int) ?? 0), wheel3: 0)
        else { throw Failure(words: "Failed to synthesize input event") }
        let held = flags(event["flags"])
        if !held.isEmpty { made.flags = held }
        return made
    case "keydown", "keyup":
        guard let code = event["key"] as? Int,
              let made = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: event["type"] as? String == "keydown")
        else { throw Failure(words: "Failed to synthesize input event") }
        made.flags = flags(event["flags"])
        return made
    case "text":
        // One grapheme as Unicode on a key-down/key-up pair, as Peekaboo types; the up is posted as its own event.
        guard let text = event["text"] as? String,
              let made = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: (event["up"] as? Bool) != true)
        else { throw Failure(words: "Failed to synthesize input event") }
        let units = Array(text.utf16)
        units.withUnsafeBufferPointer { buffer in
            if let base = buffer.baseAddress { made.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: base) }
        }
        return made
    default:
        throw Failure(words: "unknown event")
    }
}

/// Whether a global point is on a window of an excluded process: the on-screen windows under it,
/// front to back, up to the first ordinary window of another app. Another app's window above the
/// ordinary level can be see-through where it is not drawn (the Dock's covers the whole screen), so
/// it is passed over and an excluded window under it still counts. "own-window" if it is on one,
/// "unchecked" if the list or a window that may be under the point could not be read, nil if not.
func windowRefusal(_ point: CGPoint, exclude: Set<Int>) -> String? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]]
    else { return "unchecked" }
    for info in list {
        guard let raw = info[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: raw)
        else { return "unchecked" }
        guard bounds.contains(point) else { continue }
        guard let owner = info[kCGWindowOwnerPID as String] as? Int,
              let alpha = info[kCGWindowAlpha as String] as? Double,
              let layer = info[kCGWindowLayer as String] as? Int
        else { return "unchecked" }
        if exclude.contains(owner) { return "own-window" }
        if alpha <= 0 { continue }
        if layer <= 0 { return nil }
    }
    return nil
}

/// The process keys and characters go to now: Accessibility's focused application, asked of the
/// system for each event, or nil if it can't be read. Never `NSWorkspace.frontmostApplication`:
/// this process runs no main run loop, so that property keeps the app that was in front when it
/// was first read, and a bot typed into Clawtrate's own window while it named another app.
func keyTarget() -> Int? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1)
    var focused: CFTypeRef?
    guard AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute as CFString, &focused) == .success,
          let app = focused, CFGetTypeID(app) == AXUIElementGetTypeID()
    else { return nil }
    var pid: pid_t = 0
    guard AXUIElementGetPid(app as! AXUIElement, &pid) == .success, pid > 0 else { return nil }
    return Int(pid)
}

/// The process whose element Accessibility finds at a global point, or nil if it can't be read.
func elementOwner(_ point: CGPoint) -> Int? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1)
    var element: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &element) == .success,
          let found = element
    else { return nil }
    var pid: pid_t = 0
    guard AXUIElementGetPid(found, &pid) == .success, pid > 0 else { return nil }
    return Int(pid)
}

/// Whether a pointer event at a point could land on an excluded process: the window list first
/// (`windowRefusal`), then the element Accessibility finds there, so a window that lets the mouse
/// through to one of the app's can't hide it. A lookup that fails refuses ("unchecked").
func pointRefusal(_ point: CGPoint, exclude: Set<Int>) -> String? {
    if let refused = windowRefusal(point, exclude: exclude) { return refused }
    guard let owner = elementOwner(point) else { return "unchecked" }
    return exclude.contains(owner) ? "own-window" : nil
}

/// What refuses this event now, or nil: checked just before it is posted. A key or a character
/// is checked, and sent, by `post`: to the one process it was checked for.
func refusal(_ event: [String: Any], use: String, exclude: Set<Int>) -> String? {
    if stoppedUses.contains(use) { return "stopped" }
    let desktop = desktopState()
    if desktop != "unlocked" { return desktop }
    let type = event["type"] as? String
    switch type {
    case "move", "drag", "down", "up":
        let point = CGPoint(x: (event["x"] as? Double) ?? 0, y: (event["y"] as? Double) ?? 0)
        return pointRefusal(point, exclude: exclude)
    case "scroll":
        guard let point = CGEvent(source: nil)?.location else { return "unchecked" }
        return pointRefusal(point, exclude: exclude)
    default:
        return nil
    }
}

func post(_ request: [String: Any]) throws -> [String: Any] {
    guard let use = request["use"] as? String, !use.isEmpty, let event = request["event"] as? [String: Any]
    else { throw Failure(words: "invalid post") }
    let exclude = Set((request["exclude"] as? [Int]) ?? [])
    let made = try build(event)
    if let refused = refusal(event, use: use, exclude: exclude) {
        return ["refused": refused]
    }
    let type = event["type"] as? String
    if type == "keydown" || type == "keyup" || type == "text" {
        // A key or a character goes to the process that was checked, never to whichever is in
        // front by the time it is posted: a press to the one Accessibility has focused, when that
        // is not one of the app's; its release to the one its press went to, or nowhere.
        let key = keyName(event)
        let down = type == "keydown" || (type == "text" && (event["up"] as? Bool) != true)
        let pid: pid_t
        if down {
            guard let target = keyTarget() else { return ["refused": "unchecked"] }
            if exclude.contains(target) { return ["refused": "own-focus"] }
            pid = pid_t(target)
        } else {
            guard let pressed = keyTargets.take(key) else { return ["refused": NSNull()] }
            pid = pressed
        }
        // Stop wins over a read in flight: looked at again once the process is known.
        if stoppedUses.contains(use) {
            if !down { keyTargets.set(key, pid) }
            return ["refused": "stopped"]
        }
        made.postToPid(pid)
        if down { keyTargets.set(key, pid) }
        return ["refused": NSNull()]
    }
    if stoppedUses.contains(use) { return ["refused": "stopped"] }
    made.post(tap: .cghidEventTap)
    return ["refused": NSNull()]
}

/// Lets go of what a use held: only events that release, posted whatever else is true.
func release(_ request: [String: Any]) throws -> [String: Any] {
    let events = (request["events"] as? [[String: Any]]) ?? []
    for event in events {
        let type = event["type"] as? String
        guard type == "up" || type == "keyup" || (type == "text" && (event["up"] as? Bool) == true)
        else { throw Failure(words: "a release only lets go") }
    }
    for event in events {
        let made = try build(event)
        // A key or a character is let go in the process its press went to.
        let type = event["type"] as? String
        if type == "keyup" || type == "text" {
            // Only where its press went: a key this helper never pressed is let go nowhere.
            if let pid = keyTargets.take(keyName(event)) { made.postToPid(pid) }
        } else {
            made.post(tap: .cghidEventTap)
        }
    }
    return [:]
}

func handle(_ request: [String: Any]) async throws -> Any {
    guard serving else { throw Failure(words: "caller-refused") }
    switch request["op"] as? String {
    case "status": return status()
    case "ask": return ["screen": CGRequestScreenCaptureAccess()]
    case "displays": return try await displays()
    case "capture": return try await capture(request)
    case "cursor": return cursor()
    case "post": return try post(request)
    default: throw Failure(words: "unknown op")
    }
}

// Requests are read on their own thread so `stop` takes effect, and `release` lets go, before
// anything queued behind them; everything else runs one at a time, in order.
let (requests, queue) = AsyncStream<[String: Any]>.makeStream()
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = request["id"]
        else { continue }
        if request["op"] as? String == "stop", let use = request["use"] as? String {
            stoppedUses.add(use)
            answer(id, ["result": [String: Any]()])
        } else if request["op"] as? String == "release" {
            // What a bot held is let go at once, never behind a capture that has stalled.
            guard serving else { answer(id, ["error": "caller-refused"]); continue }
            do {
                answer(id, ["result": try release(request)])
            } catch let failure as Failure {
                answer(id, ["error": failure.words])
            } catch {
                answer(id, ["error": "\(error.localizedDescription)"])
            }
        } else {
            queue.yield(request)
        }
    }
    queue.finish()
}

Task {
    for await request in requests {
        let id = request["id"]!
        do {
            answer(id, ["result": try await handle(request)])
        } catch let failure as Failure {
            answer(id, ["error": failure.words])
        } catch {
            answer(id, ["error": "\(error.localizedDescription)"])
        }
    }
    exit(0)
}

dispatchMain()
