import Foundation

/// WebSocket upgrades for external setup codes. State and delegate callbacks share one queue.
final class ClawtrateSetupSockets: NSObject, URLSessionWebSocketDelegate {
  typealias Publish = (String, String, String?) -> Void

  private final class Socket {
    let id: String
    let task: URLSessionWebSocketTask
    let publish: Publish
    var opened = false

    init(id: String, task: URLSessionWebSocketTask, publish: @escaping Publish) {
      self.id = id
      self.task = task
      self.publish = publish
    }
  }

  private let queue: DispatchQueue
  private var session: URLSession!
  private var sockets: [Int: Socket] = [:]

  init(queue: DispatchQueue) {
    self.queue = queue
    super.init()
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    let callbacks = OperationQueue()
    callbacks.maxConcurrentOperationCount = 1
    callbacks.underlyingQueue = queue
    // The default trust handler checks the certificate for the name on this task.
    session = URLSession(configuration: config, delegate: self, delegateQueue: callbacks)
  }

  func open(id: String, url: String, publish: @escaping Publish) {
    guard let address = URL(string: url), address.scheme == "wss", address.host != nil,
          address.user == nil, address.password == nil, sockets.count < 8, socket(id) == nil
    else {
      publish(id, "failed", nil)
      return
    }
    var request = URLRequest(url: address)
    request.httpShouldHandleCookies = false
    let task = session.webSocketTask(with: request)
    sockets[task.taskIdentifier] = Socket(id: id, task: task, publish: publish)
    task.resume()
  }

  private func socket(_ id: String) -> Socket? {
    sockets.values.first { $0.id == id }
  }

  func send(id: String, data: String) {
    guard let socket = socket(id), socket.opened else { return }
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
      sockets.removeAll()
      session.invalidateAndCancel()
    }
  }

  private func end(_ task: URLSessionTask, _ kind: String) {
    guard let socket = sockets.removeValue(forKey: task.taskIdentifier) else { return }
    socket.task.cancel(with: .goingAway, reason: nil)
    socket.publish(socket.id, kind, nil)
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
    guard let socket = sockets[webSocketTask.taskIdentifier] else { return }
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
    task.receive { [weak self] result in
      guard let self else { return }
      self.queue.async {
        guard let socket = self.sockets[task.taskIdentifier] else { return }
        switch result {
        case .success(.string(let data)):
          socket.publish(socket.id, "message", data)
          self.receive(task)
        case .failure, .success:
          self.end(task, "failed")
        }
      }
    }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    end(webSocketTask, "closed")
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    end(task, error == nil ? "closed" : "failed")
  }
}
