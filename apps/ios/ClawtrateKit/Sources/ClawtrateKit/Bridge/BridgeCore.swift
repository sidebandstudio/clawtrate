import Foundation
import Observation

/// The `Core` the app runs on: the shared TypeScript core in JavaScriptCore, on a queue of its own
/// (`Runtime`). Each model it hands over is decoded there, and only set here, on the main actor.
@Observable @MainActor
public final class BridgeCore: Core {
  public private(set) var connection: Connection = .connecting
  public private(set) var bots: [BotRow] = []
  public private(set) var chat: ChatModel?

  @ObservationIgnored let runtime: Runtime
  /// Time spent on the main actor setting models, for the spike's numbers.
  @ObservationIgnored private(set) var mainTime: Duration = .zero

  public convenience init() {
    self.init(
      keychainService: "dev.clawtrate.core",
      folder: .applicationSupportDirectory.appending(path: "Core"))
  }

  init(keychainService: String, folder: URL) {
    let owner = Owner()
    runtime = Runtime(
      keychain: Keychain(service: keychainService), files: FileStore(folder: folder)
    ) {
      update in
      DispatchQueue.main.async { owner.core?.apply(update) }
    }
    owner.core = self
  }

  private func apply(_ update: Update) {
    let started = ContinuousClock.now
    switch update {
    case .connection(let next): connection = next
    case .bots(let next): bots = next
    case .chat(let next): chat = next
    }
    mainTime += ContinuousClock.now - started
  }

  public func pair(code: String) async throws {
    _ = try await runtime.call("pair", [code])
  }

  public func open(taskKey: String) {
    runtime.post("open", [taskKey])
  }

  public func send(_ text: String, to taskKey: String) async throws {
    _ = try await runtime.call("send", [text, taskKey])
  }

  public func stop(taskKey: String) async throws {
    _ = try await runtime.call("stop", [taskKey])
  }

  public func newTask(botId: String) async throws -> String {
    guard let key = try await runtime.call("newTask", [botId]) else {
      throw CoreError(message: "The engine made no task.")
    }
    return key
  }

  /// Stops the core's timers and socket: for the tests, which start several.
  func shutdown() {
    runtime.shutdown()
  }
}

/// The core the runtime's models go to, which it holds weakly.
@MainActor private final class Owner {
  weak var core: BridgeCore?
}
