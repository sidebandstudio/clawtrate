import AppKit
import CoreText
import SwiftUI

// Draws widgets to pictures on this Mac with the extension's own views, in seconds and with no
// Simulator: `node tools/widgets/render.ts`. Home Screen sizes are an iPhone 17's, in points.
struct Request: Codable {
  let name: String
  let widget: ShownWidget
}

@main @MainActor
struct Render {
  static let sizes: [(WidgetPlace, CGSize)] = [
    (.small, CGSize(width: 170, height: 170)), (.medium, CGSize(width: 364, height: 170)),
    (.large, CGSize(width: 364, height: 382)), (.circular, CGSize(width: 76, height: 76)),
    (.rectangular, CGSize(width: 172, height: 76)), (.inline, CGSize(width: 260, height: 24)),
  ]

  static func main() throws {
    let arguments = CommandLine.arguments
    let folder = URL(fileURLWithPath: arguments[2])
    for font in arguments.dropFirst(3) {
      CTFontManagerRegisterFontsForURL(URL(fileURLWithPath: font) as CFURL, .process, nil)
    }
    let requests = try JSONDecoder().decode(
      [Request].self, from: Data(contentsOf: URL(fileURLWithPath: arguments[1])))
    for request in requests {
      for dark in [true, false] {
        for (place, size) in sizes {
          guard let block = request.widget.moments.first?.sizes[place.rawValue] else { continue }
          let ink = WidgetInk(tint: request.widget.tint, dark: dark || place.locked, plain: place.locked,
            fill: request.widget.fill)
          let face = WidgetFace(
            block: block, widget: request.widget, place: place, ink: ink, stale: false
          )
          .padding(place.locked ? 0 : 16).frame(width: size.width, height: size.height)
          .background { if place.locked { Color(white: 0.18) } else { ink.surface } }
          .clipShape(RoundedRectangle(cornerRadius: place.locked ? (place == .circular ? 38 : 8) : 26))
          .environment(\.colorScheme, dark || place.locked ? .dark : .light)
          .environment(\.widgetMoment, Date(timeIntervalSince1970: request.widget.asOf / 1000))
          if dark, !place.locked {
            let inside = CGSize(width: size.width - 32, height: size.height - 32)
            let free = ImageRenderer(
              content: BlockView(block: block, ink: ink, place: place).frame(width: inside.width))
            // Offered no height, a chart or a ring takes its least and words take what they need.
            free.proposedSize = ProposedViewSize(width: inside.width, height: 0)
            let tall = CGFloat(free.cgImage?.height ?? 0)
            print("\(request.name) \(place.rawValue): \(Int(tall)) of \(Int(inside.height)) points high\(tall > inside.height ? ", TOO TALL" : "")")
          }
          let renderer = ImageRenderer(content: face)
          renderer.scale = 3
          guard let image = renderer.cgImage else { continue }
          let to = folder.appendingPathComponent("\(request.name)-\(place.rawValue)-\(dark ? "dark" : "light").png")
          try NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])!.write(to: to)
        }
      }
    }
  }
}
