import Observation

/// Everything the interface needs from the engine, behind one seam: the bridge to the TypeScript
/// core implements it for the app, and a stand-in implements it for previews and interface checks.
/// Each property changes on the main actor, so SwiftUI redraws only what reads it.
@MainActor
public protocol Core: AnyObject, Observable {
  var connection: Connection { get }
  var bots: [BotRow] { get }
  /// The task on screen, or nil before `open` is called or once the task is gone.
  var chat: ChatModel? { get }

  /// Joins an engine with its one-time pairing code.
  func pair(code: String) async throws
  /// Shows a task: the core loads its messages and keeps `chat` current until another is opened.
  func open(taskKey: String)
  func send(_ text: String, to taskKey: String) async throws
  func stop(taskKey: String) async throws
  /// Starts a task under the bot and returns its key, ready to open.
  func newTask(botId: String) async throws -> String
}
