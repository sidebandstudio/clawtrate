import Foundation
import Testing

@testable import ClawtrateKit

/// The repository's root, from this file's place in it.
private let root = URL(filePath: #filePath).deletingLastPathComponent()
  .appending(path: "../../../../..").standardizedFileURL

private let node: URL? = ProcessInfo.processInfo.environment["PATH"]?
  .split(separator: ":")
  .map { URL(filePath: String($0)).appending(path: "node") }
  .first { FileManager.default.isExecutableFile(atPath: $0.path) }

private let installed = FileManager.default.fileExists(
  atPath: root.appending(path: "apps/ios/bridge/node_modules").path)

/// `apps/ios/bridge/test/engine.ts`: the real engine in a temporary home, its agent scripted.
@MainActor
private final class TestEngine {
  struct Ready: Decodable {
    let botId: String
    let link: String
    let reply: String
  }

  private let process = Process()
  private let input = Pipe()
  private var lines: AsyncStream<String>.Iterator

  init(node: URL) throws {
    let output = Pipe()
    process.executableURL = node
    process.arguments = ["apps/ios/bridge/test/engine.ts"]
    process.currentDirectoryURL = root
    process.standardInput = input
    process.standardOutput = output
    let (stream, said) = AsyncStream.makeStream(of: String.self)
    lines = stream.makeAsyncIterator()
    try process.run()
    Task.detached {
      for try await line in output.fileHandleForReading.bytes.lines { said.yield(line) }
      said.finish()
    }
  }

  func read<T: Decodable>(_: T.Type) async throws -> T {
    // An actor's stored iterator can't be advanced in place.
    var iterator = lines
    defer { lines = iterator }
    guard let line = await iterator.next(isolation: #isolation) else {
      throw CoreError(message: "The test engine ended.")
    }
    return try JSONDecoder().decode(T.self, from: Data(line.utf8))
  }

  func tell(_ line: String) {
    input.fileHandleForWriting.write(Data("\(line)\n".utf8))
  }

  /// Ends its input, so it removes its home, and stops it by its PID if it hasn't gone in 10 s.
  func stop() async {
    try? input.fileHandleForWriting.close()
    for _ in 0..<100 where process.isRunning { try? await Task.sleep(for: .milliseconds(100)) }
    if process.isRunning { process.terminate() }
  }
}

@MainActor
private func until(
  _ what: String, within: Duration = .seconds(15), _ done: () -> Bool
) async throws {
  let deadline = ContinuousClock.now + within
  while !done() {
    guard ContinuousClock.now < deadline else { throw CoreError(message: "Timed out: \(what)") }
    try await Task.sleep(for: .milliseconds(2))
  }
}

private func ms(_ duration: Duration) -> String {
  String(
    format: "%.2f ms",
    Double(duration.components.attoseconds) / 1e15 + Double(duration.components.seconds) * 1000)
}

private func median(_ values: [Duration]) -> Duration { values.sorted()[values.count / 2] }

@Test(
  .enabled(if: node != nil, "node isn't on PATH: the bridge's tests run the engine with it"),
  .enabled(if: installed, "the repository's packages aren't installed: run pnpm install"),
  .timeLimit(.minutes(2)))
@MainActor
func theBridgePairsChatsStopsAndReconnects() async throws {
  let engine = try TestEngine(node: node!)
  let service = "dev.clawtrate.core.test.\(UUID().uuidString)"
  let folder = FileManager.default.temporaryDirectory.appending(path: service)
  var cores: [BridgeCore] = []
  defer {
    for core in cores { core.shutdown() }
    try? Keychain(service: service).set("clawtrate.engine", nil)
    try? FileManager.default.removeItem(at: folder)
  }
  let ready = try await engine.read(TestEngine.Ready.self)

  let first = BridgeCore(keychainService: service, folder: folder)
  cores.append(first)
  try await until("the pairing screen") { first.connection == .unpaired }
  await #expect(throws: CoreError.self) { try await first.pair(code: "not a link") }
  try await first.pair(code: ready.link)
  try await until("connected") {
    if case .connected = first.connection { true } else { false }
  }
  try await until("the bots") { first.bots.contains { $0.id == ready.botId } }
  first.shutdown()

  // A launch with the session saved: the script loads, dials and lists the bots.
  let launched = ContinuousClock.now
  let core = BridgeCore(keychainService: service, folder: folder)
  cores.append(core)
  let loaded = core.runtime.snapshot().javaScript
  try await until("the bots after a launch") { !core.bots.isEmpty }
  let coldStart = ContinuousClock.now - launched
  let bot = try #require(core.bots.first { $0.id == ready.botId })
  #expect(bot.tasks.first?.isMain == true)

  let key = try await core.newTask(botId: bot.id)
  core.open(taskKey: key)
  try await until("the new task's chat") {
    core.chat?.taskKey == key && core.chat?.loading == false
  }

  try await core.send("Plan my week", to: key)
  try await until("the message in the chat") {
    core.chat?.items.contains { $0.kind == .sent && $0.text == "Plan my week" } == true
  }
  try await until("the reply streaming") {
    core.chat?.items.contains { $0.kind == .reply && $0.streaming } == true
  }
  let before = core.runtime.snapshot()
  let mainBefore = core.mainTime
  let streamStarted = ContinuousClock.now
  try await until("the whole reply") {
    core.chat?.running == false
      && core.chat?.items.contains { $0.kind == .reply && $0.text == ready.reply && !$0.streaming }
        == true
  }
  let streamed = ContinuousClock.now - streamStarted
  let after = core.runtime.snapshot()
  let updates = after.counts["chat", default: 0] - before.counts["chat", default: 0]
  #expect(updates > 1)
  #expect(core.bots.first { $0.id == bot.id }?.tasks.contains { $0.id == key } == true)

  try await core.send("Keep going", to: key)
  try await until("the second reply under way") {
    core.chat?.running == true && core.chat?.items.last?.text.contains("word3") == true
  }
  try await core.stop(taskKey: key)
  try await until("the run stopped") { core.chat?.running == false }

  engine.tell("restart")
  struct Restarted: Decodable { let restarted: Bool }
  _ = try await engine.read(Restarted.self)
  try await until("the drop seen") {
    if case .connected = core.connection { false } else { true }
  }
  try await until("connected again", within: .seconds(30)) {
    if case .connected = core.connection { true } else { false }
  }
  try await core.send("Again", to: key)
  try await until("a reply after the restart") {
    core.chat?.items.filter { $0.kind == .reply && $0.text == ready.reply }.count == 2
      && core.chat?.running == false
  }

  var produced: [Int: (make: Duration, decode: Duration, bytes: Int)] = [:]
  for count in [100, 500] {
    var makes: [Duration] = []
    var decodes: [Duration] = []
    var bytes = 0
    for _ in 0..<10 {
      let asked = ContinuousClock.now
      let json = try #require(try await core.runtime.call("benchChat", ["\(count)"]))
      makes.append(ContinuousClock.now - asked)
      let decoding = ContinuousClock.now
      let chat = try JSONDecoder().decode(ChatModel.self, from: Data(json.utf8))
      decodes.append(ContinuousClock.now - decoding)
      #expect(chat.items.count == count)
      bytes = json.utf8.count
    }
    produced[count] = (median(makes), median(decodes), bytes)
  }

  print(
    """
    bridge numbers:
      cold start to first bots: \(ms(coldStart)) (script evaluated and started in \(ms(loaded)))
      streaming: \(updates) chat updates in \(ms(streamed)), \
    \(String(format: "%.0f", Double(updates) / (Double(streamed.components.attoseconds) / 1e18 + Double(streamed.components.seconds)))) per second
      per update: core queue \(ms((after.javaScript - before.javaScript + after.decode - before.decode) / max(updates, 1))) \
    (JavaScript and decode together, all models), main actor \(ms((core.mainTime - mainBefore) / max(updates, 1)))
      chat bytes per update while streaming: \((after.bytes["chat", default: 0] - before.bytes["chat", default: 0]) / max(updates, 1))
      100-message chat: made in \(ms(produced[100]!.make)), decoded in \(ms(produced[100]!.decode)), \(produced[100]!.bytes) bytes
      500-message chat: made in \(ms(produced[500]!.make)), decoded in \(ms(produced[500]!.decode)), \(produced[500]!.bytes) bytes
    """)
  await engine.stop()
}
