import Foundation
import JavaScriptCore
import os

/// A model the core handed over, decoded.
enum Update: Sendable {
  case connection(Connection)
  case bots([BotRow])
  case chat(ChatModel?)
}

/// What the core cost on its queue, for the spike's numbers: time in JavaScript, time decoding,
/// and each model's count and bytes.
struct Stats: Sendable {
  var javaScript: Duration = .zero
  var decode: Duration = .zero
  var counts: [String: Int] = [:]
  var bytes: [String: Int] = [:]
}

/// The core's words for what went wrong, as the TypeScript core threw them.
public struct CoreError: LocalizedError, Sendable {
  public let message: String
  public var errorDescription: String? { message }
}

/// The TypeScript core (`core.js`, built from `apps/ios/bridge`) in a JSContext of its own, used
/// only on `queue`, never the main thread. It supplies what JavaScriptCore lacks of a web runtime
/// (`src/globals.ts` holds the JavaScript half): timers, a socket of the browser's shape on
/// `URLSessionWebSocketTask`, secure random numbers and a log; and the host `start` takes: the
/// Keychain, a file, and `receive` for each model.
final class Runtime: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  let queue = DispatchQueue(label: "dev.clawtrate.core", qos: .userInitiated)
  private let keychain: Keychain
  private let files: FileStore
  private let receive: @Sendable (Update) -> Void
  private let logger = Logger(subsystem: "dev.clawtrate", category: "core")
  private var context: JSContext?
  private var api: JSValue?
  private var nextId = 0
  private var timers: [Int: (source: DispatchSourceTimer, callback: JSValue, repeats: Bool)] = [:]
  private var sockets: [Int: (task: URLSessionWebSocketTask, js: JSValue)] = [:]
  private var session: URLSession?
  private var stats = Stats()

  init(keychain: Keychain, files: FileStore, receive: @escaping @Sendable (Update) -> Void) {
    self.keychain = keychain
    self.files = files
    self.receive = receive
    super.init()
    queue.async { self.load() }
  }

  private func load() {
    let operations = OperationQueue()
    operations.underlyingQueue = queue
    operations.maxConcurrentOperationCount = 1
    // The delegate's callbacks and each receive's answer come on `queue`.
    session = URLSession(configuration: .default, delegate: self, delegateQueue: operations)
    guard let context = JSContext(),
      let url = Bundle.module.url(forResource: "core", withExtension: "js"),
      let script = try? String(contentsOf: url, encoding: .utf8)
    else { return logger.fault("The core's script couldn't be loaded.") }
    self.context = context
    context.name = "Clawtrate core"
    context.exceptionHandler = { [weak self] _, exception in
      self?.logger.error("core: \(exception?.toString() ?? "", privacy: .public)")
    }
    context.setObject(natives(context), forKeyedSubscript: "__native" as NSString)
    timed { _ = context.evaluateScript(script, withSourceURL: url) }
    api = context.objectForKeyedSubscript("clawtrate")
    timed { _ = api?.invokeMethod("start", withArguments: [host(context)]) }
  }

  private func object(_ context: JSContext, _ members: [String: Any]) -> JSValue {
    let object = JSValue(newObjectIn: context)!
    for (name, value) in members { object.setObject(value, forKeyedSubscript: name as NSString) }
    return object
  }

  private func string(_ value: String?) -> JSValue {
    let context = JSContext.current()!
    return value.map { JSValue(object: $0, in: context) } ?? JSValue(nullIn: context)
  }

  /// Throws into the JavaScript that called, with `error`'s words.
  private func raise(_ error: Error) {
    let context = JSContext.current()!
    context.exception = JSValue(newErrorFromMessage: "\(error)", in: context)
  }

  private func natives(_ context: JSContext) -> JSValue {
    let setTimer: @convention(block) (JSValue, Double, Bool) -> Int = {
      [weak self] callback, ms, repeats in
      self?.setTimer(callback, ms: ms, repeats: repeats) ?? 0
    }
    let clearTimer: @convention(block) (Int) -> Void = { [weak self] id in
      self?.timers.removeValue(forKey: id)?.source.cancel()
    }
    let socketOpen: @convention(block) (String, JSValue) -> Int = { [weak self] url, js in
      self?.openSocket(url, js) ?? 0
    }
    let socketSend: @convention(block) (Int, String) -> Void = { [weak self] id, text in
      self?.sockets[id]?.task.send(.string(text)) { _ in }
    }
    let socketClose: @convention(block) (Int, Int) -> Void = { [weak self] id, code in
      self?.closeSocket(id, code: code)
    }
    let randomBytes: @convention(block) (Int) -> [UInt8] = { count in
      var bytes = [UInt8](repeating: 0, count: count)
      // Without secure random numbers no id is made: core throws rather than fall back.
      guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return [] }
      return bytes
    }
    let log: @convention(block) (String, String) -> Void = { [weak self] level, message in
      switch level {
      case "error": self?.logger.error("\(message, privacy: .public)")
      case "debug": self?.logger.debug("\(message, privacy: .public)")
      default: self?.logger.info("\(message, privacy: .public)")
      }
    }
    return object(
      context,
      [
        "setTimer": setTimer, "clearTimer": clearTimer, "socketOpen": socketOpen,
        "socketSend": socketSend, "socketClose": socketClose, "randomBytes": randomBytes,
        "log": log,
      ])
  }

  private func host(_ context: JSContext) -> JSValue {
    let push: @convention(block) (String, String) -> Void = { [weak self] name, json in
      self?.decode(name, json)
    }
    let secret: @convention(block) (String) -> JSValue = { [weak self] key in
      self?.string(self?.keychain.get(key)) ?? JSValue(nullIn: JSContext.current())
    }
    let keepSecret: @convention(block) (String, JSValue) -> Void = { [weak self] key, value in
      do {
        try self?.keychain.set(key, value.isNull || value.isUndefined ? nil : value.toString())
      } catch { self?.raise(error) }
    }
    let read: @convention(block) (String) -> JSValue = { [weak self] key in
      self?.string(self?.files.get(key)) ?? JSValue(nullIn: JSContext.current())
    }
    let write: @convention(block) (String, String) -> Void = { [weak self] key, value in
      do { try self?.files.set(key, value) } catch { self?.raise(error) }
    }
    #if targetEnvironment(simulator) || os(macOS)
      let loopback = true
    #else
      let loopback = false
    #endif
    return object(
      context,
      [
        "push": push, "secret": secret, "keepSecret": keepSecret, "read": read, "write": write,
        "deviceModel": deviceModel() as Any, "loopback": loopback,
      ])
  }

  private func decode(_ name: String, _ json: String) {
    let data = Data(json.utf8)
    let started = ContinuousClock.now
    let decoder = JSONDecoder()
    do {
      let update: Update =
        switch name {
        case "connection": .connection(try decoder.decode(Connection.self, from: data))
        case "bots": .bots(try decoder.decode([BotRow].self, from: data))
        default: .chat(try decoder.decode(ChatModel?.self, from: data))
        }
      stats.decode += ContinuousClock.now - started
      stats.counts[name, default: 0] += 1
      stats.bytes[name, default: 0] += data.count
      receive(update)
    } catch {
      logger.fault("The core's \(name, privacy: .public) didn't decode: \(error, privacy: .public)")
    }
  }

  /// Runs JavaScript from outside it, counting its time.
  private func timed<T>(_ work: () -> T) -> T {
    let started = ContinuousClock.now
    defer { stats.javaScript += ContinuousClock.now - started }
    return work()
  }

  private func setTimer(_ callback: JSValue, ms: Double, repeats: Bool) -> Int {
    nextId += 1
    let id = nextId
    let source = DispatchSource.makeTimerSource(queue: queue)
    let interval = DispatchTimeInterval.microseconds(Int(max(ms, 0) * 1000))
    source.schedule(deadline: .now() + interval, repeating: repeats ? interval : .never)
    source.setEventHandler { [weak self] in self?.fire(id) }
    timers[id] = (source, callback, repeats)
    source.resume()
    return id
  }

  private func fire(_ id: Int) {
    guard let timer = timers[id] else { return }
    if !timer.repeats {
      timers[id] = nil
      timer.source.cancel()
    }
    timed { _ = timer.callback.call(withArguments: []) }
  }

  private func openSocket(_ address: String, _ js: JSValue) -> Int {
    nextId += 1
    let id = nextId
    guard let url = URL(string: address), let session else {
      queue.async { [weak self] in self?.closed(id, code: 1006, reason: "", failed: true) }
      return id
    }
    let task = session.webSocketTask(with: url)
    // The engine sends a task's newest page in one frame, which can pass the default 1 MiB.
    task.maximumMessageSize = 64 << 20
    sockets[id] = (task, js)
    task.resume()
    listen(id)
    return id
  }

  private func listen(_ id: Int) {
    sockets[id]?.task.receive { [weak self] result in
      guard let self else { return }
      queue.async {
        guard let js = self.sockets[id]?.js, case .success(let message) = result else { return }
        let text =
          switch message {
          case .string(let text): text
          case .data(let data): String(decoding: data, as: UTF8.self)
          @unknown default: ""
          }
        self.timed { _ = js.invokeMethod("_message", withArguments: [text]) }
        self.listen(id)
      }
    }
  }

  private func closeSocket(_ id: Int, code: Int) {
    guard let task = sockets[id]?.task else { return }
    task.cancel(
      with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: nil)
    // As a browser's does: the close is told after `close()` returns.
    queue.async { [weak self] in self?.closed(id, code: code, reason: "", failed: false) }
  }

  private func closed(_ id: Int, code: Int, reason: String, failed: Bool) {
    guard let js = sockets.removeValue(forKey: id)?.js else { return }
    timed { _ = js.invokeMethod("_closed", withArguments: [code, reason, failed]) }
  }

  private func id(of task: URLSessionTask) -> Int? {
    sockets.first { $0.value.task === task }?.key
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    guard let id = id(of: webSocketTask), let js = sockets[id]?.js else { return }
    timed { _ = js.invokeMethod("_open", withArguments: []) }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    guard let id = id(of: webSocketTask) else { return }
    let words = reason.map { String(decoding: $0, as: UTF8.self) } ?? ""
    closed(id, code: closeCode.rawValue, reason: words, failed: false)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let id = id(of: task) else { return }
    closed(id, code: 1006, reason: "", failed: error != nil)
  }

  /// Calls one of the core's functions; a promise it returns is waited for. Its answer when that
  /// is a string, else nil.
  func call(_ name: String, _ arguments: [String]) async throws -> String? {
    try await withCheckedThrowingContinuation { continuation in
      queue.async { [self] in
        guard let context, let api else {
          return continuation.resume(throwing: CoreError(message: "The core didn't start."))
        }
        let result = timed { api.invokeMethod(name, withArguments: arguments) }
        if let exception = context.exception {
          context.exception = nil
          return continuation.resume(throwing: Self.error(exception))
        }
        guard let result, result.forProperty("then").isObject else {
          return continuation.resume(returning: result?.isString == true ? result?.toString() : nil)
        }
        let resolve: @convention(block) (JSValue) -> Void = { value in
          continuation.resume(returning: value.isString ? value.toString() : nil)
        }
        let reject: @convention(block) (JSValue) -> Void = { error in
          continuation.resume(throwing: Self.error(error))
        }
        _ = result.invokeMethod(
          "then",
          withArguments: [
            JSValue(object: resolve, in: context)!, JSValue(object: reject, in: context)!,
          ])
      }
    }
  }

  /// Calls one of the core's functions that answers nothing, in order with every other call.
  func post(_ name: String, _ arguments: [String]) {
    queue.async { [self] in
      _ = timed { api?.invokeMethod(name, withArguments: arguments) }
      if let exception = context?.exception {
        context?.exception = nil
        logger.error(
          "core \(name, privacy: .public): \(Self.error(exception).message, privacy: .public)")
      }
    }
  }

  private static func error(_ value: JSValue) -> CoreError {
    let message = value.forProperty("message")
    return CoreError(message: message?.isString == true ? message!.toString() : value.toString())
  }

  func snapshot() -> Stats { queue.sync { stats } }

  /// Stops every timer and socket, and lets the context go.
  func shutdown() {
    queue.sync {
      for timer in timers.values { timer.source.cancel() }
      timers = [:]
      for socket in sockets.values { socket.task.cancel(with: .goingAway, reason: nil) }
      sockets = [:]
      session?.invalidateAndCancel()
      api = nil
      context = nil
    }
  }
}

/// The model's machine identifier, such as "iPhone18,3", which names the device to the engine.
private func deviceModel() -> String? {
  var info = utsname()
  uname(&info)
  let machine = withUnsafeBytes(of: &info.machine) {
    String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
  }
  return machine.isEmpty ? nil : machine
}
