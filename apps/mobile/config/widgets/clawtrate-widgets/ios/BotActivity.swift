import ActivityKit

enum RunState: String, Codable {
  case working, needsYou, done, stopped, failed
}

struct BotActivity: ActivityAttributes, Hashable {
  let engineId: String
  let botId: String
  let taskId: String
  let turnId: String

  struct ContentState: Codable, Hashable {
    let state: RunState
    let since: Double
  }
}
