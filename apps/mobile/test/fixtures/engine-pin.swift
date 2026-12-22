// Exercise the app's actual trust challenge and WebSocket upgrade against a local test engine.
let queue = DispatchQueue(label: "wifi.test")
let sockets = ClawtrateSetupSockets(queue: queue)
let address = CommandLine.arguments[1]
let pin = CommandLine.arguments[2]
let other = (pin.hasPrefix("A") ? "B" : "A") + String(pin.dropFirst())

func check(_ remaining: ArraySlice<String>) {
  guard let next = remaining.first else { exit(0) }
  let expected = next.hasPrefix("wrong-") ? other : pin
  sockets.open(id: next, url: address, pin: expected) { id, kind, data in
    let peerCloses = id == "used-code" || id == "removed-phone"
    switch kind {
    case "open":
      sockets.send(id: id, data: id)
    case "message":
      if id == "large-task" { print(id, data?.utf8.count ?? 0) }
      else { print(id, data ?? "empty") }
      if !peerCloses { sockets.close(id: id) }
    case "closed", "failed":
      if peerCloses { print(id, "end") }
      else if kind == "failed" { print(id, kind) }
      queue.async { check(remaining.dropFirst()) }
    default:
      exit(1)
    }
  }
}

queue.async {
  check(["pair", "resume", "wrong-pair", "wrong-resume", "redirect",
         "used-code", "removed-phone", "large-task"])
}
dispatchMain()
