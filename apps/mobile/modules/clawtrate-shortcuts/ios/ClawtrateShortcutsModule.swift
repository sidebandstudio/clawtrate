import ExpoModulesCore
import Foundation

// A reinstall must start empty, even before the first launch. Protect the entire
// directory so the atomic replacement and its temporary copy stay out of backups.
public final class ClawtrateShortcutsModule: Module {
  private static let folder = URL.applicationSupportDirectory.appending(path: "Shortcuts")
  private static let file = folder.appending(path: "bots.json")

  public static var refresh: (() -> Void)?

  public static func readBots() throws -> String {
    do { return try String(contentsOf: file, encoding: .utf8) }
    catch CocoaError.fileReadNoSuchFile { return "[]" }
  }

  private static func write(_ names: String) throws {
    var directory = folder
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    try Data(names.utf8).write(to: file, options: [.atomic, .completeFileProtection])
    refresh?()
  }

  // An intent can run before React mounts, or while it is switching machines.
  private static var pending = [[String: String]]()
  private static weak var listener: ClawtrateShortcutsModule?

  @MainActor public static func open(engineId: String, botId: String, text: String?) {
    var request = ["engineId": engineId, "botId": botId]
    request["text"] = text
    pending.append(request)
    listener?.sendEvent("onShortcut")
  }

  public func definition() -> ModuleDefinition {
    Name("ClawtrateShortcuts")
    Events("onShortcut")
    Function("read") { try Self.readBots() }
    Function("write") { (names: String) in try Self.write(names) }
    AsyncFunction("take") { () -> [[String: String]] in
      defer { Self.pending.removeAll() }
      return Self.pending
    }.runOnQueue(.main)
    OnStartObserving {
      DispatchQueue.main.async {
        Self.listener = self
        if !Self.pending.isEmpty { self.sendEvent("onShortcut") }
      }
    }
    OnStopObserving {
      DispatchQueue.main.async { Self.listener = nil }
    }
  }
}
