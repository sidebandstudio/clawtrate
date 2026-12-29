import ActivityKit

struct BotActivity: ActivityAttributes, Hashable {
  let engineId: String
  let botId: String
  let taskId: String

  enum State: String, Codable {
    case working, needsYou, done, stopped, failed
  }

  struct ContentState: Codable, Hashable {
    let state: State
    let since: Double
  }
}
