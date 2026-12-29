// Finds the bot's name as the extension does, in keychain items held in a dictionary: two engines'
// names side by side, then only the one engine's names an older build kept.
let names = { (engineId: String, name: String) in
  try! JSONSerialization.data(withJSONObject: ["engineId": engineId, "names": ["bot-1": name]])
}
let both = ["names.engine-1": names("engine-1", "Otto"), "names.engine-2": names("engine-2", "Iris")]
let older = ["names": names("engine-1", "Otto")]
let asked = [
  (both, "engine-1"), (both, "engine-2"), (both, "engine-3"), (older, "engine-1"),
  (older, "engine-2"),
]
for (kept, engineId) in asked {
  print(engineId, Brief.botName(engineId: engineId, botId: "bot-1", kept: { kept[$0] }) ?? "nil")
}
