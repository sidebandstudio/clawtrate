import CryptoKit
import Foundation
import Security

/// Same pin as the engine's pinOf. A renewed certificate may keep the same P-256 key.
enum EnginePublicKey {
  static func matches(_ trust: SecTrust, pin: String) -> Bool {
    guard SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
          let key = SecTrustCopyKey(trust),
          let bytes = SecKeyCopyExternalRepresentation(key, nil) as Data?,
          let point = try? P256.Signing.PublicKey(x963Representation: bytes)
    else { return false }
    let digest = SHA256.hash(data: point.derRepresentation)
    let actual = Data(digest).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return actual == pin
  }
}

/// All state and delegate callbacks share one serial queue.
final class ClawtrateSetupSockets: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  typealias Publish = (String, String, String?) -> Void

  private final class Socket {
    let id: String
    let session: URLSession
    let task: URLSessionWebSocketTask
    let pin: String
    let publish: Publish
    var verified = false
    var opened = false
    var receiving = false
    var endAfterReceive: String?

    init(id: String, session: URLSession, task: URLSessionWebSocketTask, pin: String,
         publish: @escaping Publish) {
      self.id = id
      self.session = session
      self.task = task
      self.pin = pin
      self.publish = publish
    }
  }

  private let queue: DispatchQueue
  private var sockets: [ObjectIdentifier: Socket] = [:]

  init(queue: DispatchQueue) {
    self.queue = queue
    super.init()
  }

  func open(id: String, url: String, pin: String, publish: @escaping Publish) {
    guard let address = URL(string: url), address.scheme == "wss", address.host != nil,
          address.user == nil, address.password == nil, address.path == "/ws",
          address.query == nil, address.fragment == nil, pin.utf8.count == 43,
          sockets.count < 8, socket(id) == nil
    else {
      publish(id, "failed", nil)
      return
    }
    // Trust challenges belong to a session. Never reuse a connection checked for another pin.
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    let callbacks = OperationQueue()
    callbacks.maxConcurrentOperationCount = 1
    callbacks.underlyingQueue = queue
    let session = URLSession(configuration: config, delegate: self, delegateQueue: callbacks)
    var request = URLRequest(url: address)
    request.httpShouldHandleCookies = false
    let task = session.webSocketTask(with: request)
    // A task snapshot can include many messages in a single frame.
    task.maximumMessageSize = 64 * 1024 * 1024
    sockets[ObjectIdentifier(task)] = Socket(
      id: id, session: session, task: task, pin: pin, publish: publish)
    task.resume()
  }

  private func socket(_ id: String) -> Socket? {
    sockets.values.first { $0.id == id }
  }

  func send(id: String, data: String) {
    guard let socket = socket(id), socket.opened, socket.endAfterReceive == nil else { return }
    let task = socket.task
    task.send(.string(data)) { [weak self] error in
      guard let self, error != nil else { return }
      self.queue.async { self.end(task, "failed") }
    }
  }

  func close(id: String) {
    guard let socket = socket(id) else { return }
    end(socket.task, "closed")
  }

  func closeAll() {
    queue.async { [self] in
      for socket in sockets.values { socket.session.invalidateAndCancel() }
      sockets.removeAll()
    }
  }

  private func end(_ task: URLSessionTask, _ kind: String) {
    guard let socket = sockets.removeValue(forKey: ObjectIdentifier(task)) else { return }
    socket.task.cancel(with: .goingAway, reason: nil)
    socket.session.invalidateAndCancel()
    socket.publish(socket.id, kind, nil)
  }

  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let socket = sockets.values.first { $0.session === session }
    let space = challenge.protectionSpace
    guard let socket, space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = space.serverTrust, EnginePublicKey.matches(trust, pin: socket.pin)
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      if let socket { end(socket.task, "failed") }
      return
    }
    socket.verified = true
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
    end(task, "failed")
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol negotiatedProtocol: String?
  ) {
    guard let socket = sockets[ObjectIdentifier(webSocketTask)], socket.session === session,
          socket.verified else {
      end(webSocketTask, "failed")
      return
    }
    // A response is available on some system versions. A non-upgrade cannot send a frame.
    if let response = webSocketTask.response as? HTTPURLResponse, response.statusCode != 101 {
      end(webSocketTask, "failed")
      return
    }
    socket.opened = true
    socket.publish(socket.id, "open", nil)
    receive(webSocketTask)
  }

  private func receive(_ task: URLSessionWebSocketTask) {
    guard let socket = sockets[ObjectIdentifier(task)] else { return }
    socket.receiving = true
    // URLSession delivers completions on our serial delegate queue. Apply the frame here,
    // before a close can overtake it. An explicit local cancel still removes the socket at once.
    task.receive { [weak self] result in
      guard let self, let socket = self.sockets[ObjectIdentifier(task)] else { return }
      socket.receiving = false
      if case .success(.string(let data)) = result {
        socket.publish(socket.id, "message", data)
        self.receive(task)
      } else {
        self.end(task, socket.endAfterReceive ?? "failed")
      }
    }
  }

  // The last update and a refusal may both be waiting when the peer closes. Drain all
  // available messages before reporting the end.
  private func peerEnded(_ task: URLSessionTask, _ kind: String) {
    guard let socket = sockets[ObjectIdentifier(task)] else { return }
    if socket.receiving {
      socket.endAfterReceive = socket.endAfterReceive ?? kind
    } else {
      end(task, kind)
    }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    peerEnded(webSocketTask, "closed")
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    peerEnded(task, error == nil ? "closed" : "failed")
    guard let socket = sockets[ObjectIdentifier(task)], socket.receiving,
          let kind = socket.endAfterReceive else { return }
    // The task has finished. Bound the wait if the system never settles the pending read.
    queue.asyncAfter(deadline: .now() + 1) { [weak self] in self?.end(task, kind) }
  }
}
