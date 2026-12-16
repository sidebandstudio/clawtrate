// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "ClawtrateKit",
  // macOS too, so the core and its tests run with `swift test` on any Mac, with no Simulator.
  platforms: [.iOS(.v26), .macOS(.v26)],
  products: [.library(name: "ClawtrateKit", targets: ["ClawtrateKit"])],
  targets: [
    // The shared TypeScript core, built by `pnpm ios:bridge` (apps/ios/bridge).
    .target(name: "ClawtrateKit", resources: [.copy("Resources/core.js")]),
    .testTarget(name: "ClawtrateKitTests", dependencies: ["ClawtrateKit"]),
  ]
)
