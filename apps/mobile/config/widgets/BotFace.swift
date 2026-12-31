import SwiftUI

/// A bot's creature as `avatarScene` in packages/core describes it: shapes on a 40-unit grid. The
/// app writes the scenes, and the extension only draws them, still, since a widget plays no motion.
struct BotScene: Codable {
  let root: FaceShape
  let fit: Double
  let shift: [Double]
  let muted: Bool
}

struct FaceShape: Codable {
  struct Gradient: Codable {
    let x1, y1, x2, y2: Double
    let stops: [Stop]
  }
  struct Stop: Codable {
    let at: Double
    let colour: String
    let opacity: Double

    init(from decoder: Decoder) throws {
      var values = try decoder.unkeyedContainer()
      at = try values.decode(Double.self)
      colour = try values.decode(String.self)
      opacity = try values.decode(Double.self)
    }

    func encode(to encoder: Encoder) throws {
      var values = encoder.unkeyedContainer()
      try values.encode(at)
      try values.encode(colour)
      try values.encode(opacity)
    }
  }

  let kind: String
  let children: [FaceShape]?
  let d: String?
  let cx, cy, r, rx, ry, x, y, width, height: Double?
  let fill, stroke, transform, clip: String?
  let gradient: Gradient?
  let strokeWidth, opacity, rotate: Double?
  let round, fine: Bool?
  let dash, origin: [Double]?
}

struct BotFace: View {
  /// What a group passes down to the shapes in it, as SVG does.
  private struct Pen {
    var fill = "#000000"
    var stroke = "none"
    var width = 1.0
    var round = false

    func with(_ shape: FaceShape) -> Pen {
      Pen(
        fill: shape.fill ?? fill, stroke: shape.stroke ?? stroke,
        width: shape.strokeWidth ?? width, round: shape.round ?? round)
    }
  }

  let scene: BotScene

  var body: some View {
    GeometryReader { space in
      let side = min(space.size.width, space.size.height)
      // What a bot holds up, such as its question, reaches past the square, and a canvas clips.
      let canvas = side * 1.5
      Canvas { context, _ in
        context.translateBy(x: canvas / 2, y: canvas / 2)
        context.scaleBy(x: side / 40, y: side / 40)
        context.translateBy(x: scene.shift[0], y: scene.shift[1])
        context.scaleBy(x: scene.fit, y: scene.fit)
        context.translateBy(x: -20, y: -20)
        draw(scene.root, in: context, pen: Pen(), side: side)
      }
      .frame(width: canvas, height: canvas)
      .position(x: space.size.width / 2, y: space.size.height / 2)
    }
    .aspectRatio(1, contentMode: .fit)
    .accessibilityHidden(true)
  }

  private func draw(_ shape: FaceShape, in outer: GraphicsContext, pen above: Pen, side: Double) {
    // `AVATAR_FINE_MIN_PX`: finer marks only smudge a face this small.
    if shape.fine == true, side < 21 { return }
    let pen = above.with(shape)
    var context = outer
    if let turn = shape.rotate, let origin = shape.origin {
      context.translateBy(x: origin[0], y: origin[1])
      context.rotate(by: .degrees(turn))
      context.translateBy(x: -origin[0], y: -origin[1])
    }
    if let transform = shape.transform { context.concatenate(FacePath.transform(transform)) }
    if let clip = shape.clip {
      // `AVATAR_EYE_CLIP`
      let r = clip == "eye" ? 3.1 : 3.7
      context.clip(to: Path(ellipseIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)))
    }
    if let children = shape.children {
      guard let opacity = shape.opacity else {
        for child in children { draw(child, in: context, pen: pen, side: side) }
        return
      }
      context.opacity *= opacity
      context.drawLayer { layer in
        for child in children { draw(child, in: layer, pen: pen, side: side) }
      }
      return
    }
    context.opacity *= shape.opacity ?? 1
    let path = outline(shape)
    if let gradient = shape.gradient {
      let box = path.boundingRect
      context.fill(
        path,
        with: .linearGradient(
          SwiftUI.Gradient(
            stops: gradient.stops.map {
              .init(color: paint($0.colour).opacity($0.opacity), location: $0.at)
            }),
          startPoint: CGPoint(
            x: box.minX + gradient.x1 * box.width, y: box.minY + gradient.y1 * box.height),
          endPoint: CGPoint(
            x: box.minX + gradient.x2 * box.width, y: box.minY + gradient.y2 * box.height)))
    } else if pen.fill != "none" {
      context.fill(path, with: .color(paint(pen.fill)))
    }
    guard pen.stroke != "none" else { return }
    // A circle's dash is given for a path length of 100.
    let unit = shape.kind == "circle" ? 2 * Double.pi * (shape.r ?? 0) / 100 : 1
    context.stroke(
      path, with: .color(paint(pen.stroke)),
      style: StrokeStyle(
        lineWidth: pen.width, lineCap: pen.round ? .round : .butt,
        lineJoin: pen.round ? .round : .miter, dash: (shape.dash ?? []).map { $0 * unit }))
  }

  private func outline(_ shape: FaceShape) -> Path {
    switch shape.kind {
    case "path": return FacePath.path(shape.d ?? "")
    case "rect":
      let box = CGRect(
        x: shape.x ?? 0, y: shape.y ?? 0, width: shape.width ?? 0, height: shape.height ?? 0)
      return Path(roundedRect: box, cornerRadius: shape.rx ?? 0, style: .circular)
    default:
      let (rx, ry) = (shape.rx ?? shape.r ?? 0, shape.ry ?? shape.r ?? 0)
      return Path(
        ellipseIn: CGRect(
          x: (shape.cx ?? 0) - rx, y: (shape.cy ?? 0) - ry, width: 2 * rx, height: 2 * ry))
    }
  }

  private func paint(_ hex: String) -> Color {
    let value = Int(hex.dropFirst(), radix: 16) ?? 0
    var channels = [value >> 16 & 255, value >> 8 & 255, value & 255].map { Double($0) / 255 }
    if scene.muted {
      // CSS saturate(0.4) brightness(0.85), as the apps mute a stopped bot.
      let grey = 0.213 * channels[0] + 0.715 * channels[1] + 0.072 * channels[2]
      channels = channels.map { 0.85 * (0.4 * $0 + 0.6 * grey) }
    }
    return Color(.sRGB, red: channels[0], green: channels[1], blue: channels[2])
  }
}

/// The part of SVG the creatures are written in: absolute M L H V Q C S A Z, and
/// translate, scale and rotate.
enum FacePath {
  static func path(_ d: String) -> Path {
    var path = Path()
    var at = CGPoint.zero
    var lastControl: CGPoint?
    for (command, n) in commands(d) {
      let sizes: [Character: Int] = ["M": 2, "L": 2, "H": 1, "V": 1, "Q": 4, "C": 6, "S": 4, "A": 7]
      guard let size = sizes[command] else {
        path.closeSubpath()
        at = path.currentPoint ?? at
        continue
      }
      for start in stride(from: 0, to: n.count - size + 1, by: size) {
        func point(_ index: Int) -> CGPoint {
          CGPoint(x: n[start + index], y: n[start + index + 1])
        }
        var control: CGPoint?
        switch command {
        case "M" where start == 0: path.move(to: point(0))
        case "M", "L": path.addLine(to: point(0))
        case "H": path.addLine(to: CGPoint(x: n[start], y: at.y))
        case "V": path.addLine(to: CGPoint(x: at.x, y: n[start]))
        case "Q": path.addQuadCurve(to: point(2), control: point(0))
        case "C":
          control = point(2)
          path.addCurve(to: point(4), control1: point(0), control2: point(2))
        case "S":
          control = point(0)
          let mirrored = lastControl.map { CGPoint(x: 2 * at.x - $0.x, y: 2 * at.y - $0.y) } ?? at
          path.addCurve(to: point(2), control1: mirrored, control2: point(0))
        default:
          arc(
            &path, from: at, to: point(5), rx: n[start], ry: n[start + 1],
            turn: n[start + 2] * .pi / 180, large: n[start + 3] != 0, sweep: n[start + 4] != 0)
        }
        lastControl = control
        at = path.currentPoint ?? at
      }
    }
    return path
  }

  static func transform(_ text: String) -> CGAffineTransform {
    var result = CGAffineTransform.identity
    for part in text.split(separator: ")") {
      let pieces = part.split(separator: "(")
      guard pieces.count == 2 else { continue }
      let n = numbers(pieces[1])
      switch pieces[0].trimmingCharacters(in: .whitespaces) {
      case "translate": result = result.translatedBy(x: n[0], y: n.count > 1 ? n[1] : 0)
      case "scale": result = result.scaledBy(x: n[0], y: n.count > 1 ? n[1] : n[0])
      case "rotate":
        let (x, y) = n.count > 2 ? (n[1], n[2]) : (0, 0)
        result = result.translatedBy(x: x, y: y).rotated(by: n[0] * .pi / 180)
          .translatedBy(x: -x, y: -y)
      default: break
      }
    }
    return result
  }

  private static func commands(_ d: String) -> [(Character, [Double])] {
    var found: [(Character, Substring)] = []
    var rest = d[...]
    while let start = rest.firstIndex(where: \.isLetter) {
      let after = rest.index(after: start)
      let end = rest[after...].firstIndex(where: \.isLetter) ?? rest.endIndex
      found.append((rest[start], rest[after..<end]))
      rest = rest[end...]
    }
    return found.map { ($0.0, numbers($0.1)) }
  }

  private static func numbers(_ text: Substring) -> [Double] {
    var found: [Double] = []
    var number = ""
    for character in String(text) + " " {
      let ends =
        character == " " || character == "," || character == "\n" || character == "-"
        || (character == "." && number.contains("."))
      if ends {
        if let value = Double(number) { found.append(value) }
        number = ""
      }
      if character.isNumber || character == "." || character == "-" { number.append(character) }
    }
    return found
  }

  /// SVG's arc from one end to the other, as Path's arc about a centre (SVG 1.1, F.6.5).
  private static func arc(
    _ path: inout Path, from: CGPoint, to: CGPoint, rx: Double, ry: Double, turn: Double,
    large: Bool, sweep: Bool
  ) {
    let unturn = CGAffineTransform(rotationAngle: -turn)
    let half = CGPoint(x: (from.x - to.x) / 2, y: (from.y - to.y) / 2).applying(unturn)
    let reach = pow(half.x / rx, 2) + pow(half.y / ry, 2)
    let grow = max(1, reach.squareRoot())
    let (a, b) = (rx * grow, ry * grow)
    let (px, py) = (half.x / a, half.y / b)
    let square = px * px + py * py
    guard square > 0 else { return }
    let far = max(0, 1 / square - 1).squareRoot() * (large == sweep ? -1 : 1)
    let centre = CGPoint(x: far * py, y: -far * px)
    let start = atan2(py - centre.y, px - centre.x)
    let end = atan2(-py - centre.y, -px - centre.x)
    let middle = CGPoint(x: (from.x + to.x) / 2, y: (from.y + to.y) / 2)
    let place = CGAffineTransform(translationX: middle.x, y: middle.y).rotated(by: turn)
      .scaledBy(x: a, y: b)
    path.addArc(
      center: centre, radius: 1, startAngle: .radians(start), endAngle: .radians(end),
      clockwise: !sweep, transform: place)
  }
}
