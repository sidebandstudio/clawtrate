// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "ClawtrateKit",
  // macOS too, so the core and its tests run with `swift test` on any Mac, with no Simulator.
  platforms: [.iOS(.v26), .macOS(.v26)],
  products: [.library(name: "ClawtrateKit", targets: ["ClawtrateKit"])],
  targets: [
    .target(name: "ClawtrateKit"),
    .testTarget(name: "ClawtrateKitTests", dependencies: ["ClawtrateKit"]),
  ]
)
