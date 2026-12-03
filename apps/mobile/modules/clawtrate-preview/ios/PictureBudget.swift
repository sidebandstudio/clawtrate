import Foundation
import ImageIO
import UniformTypeIdentifiers

// Inspect the transferred file without caching decoded pixels. Animated frames can share a
// canvas bigger than any one frame's update rectangle, so charge each frame for the full canvas.
enum PictureBudget {
  static func pixels(_ base64: String, mime: String) -> Int {
    guard ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(mime),
      base64.utf8.count <= 6_990_508, // 5 MiB in base64
      let bytes = Data(base64Encoded: base64), bytes.count <= 5 * 1024 * 1024
    else { return 0 }
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(bytes as CFData, options),
      let type = CGImageSourceGetType(source), UTType(type as String)?.preferredMIMEType == mime,
      CGImageSourceGetStatus(source) == .statusComplete
    else { return 0 }
    let count = CGImageSourceGetCount(source)
    guard (1...128).contains(count) else { return 0 }
    let canvas = CGImageSourceCopyProperties(source, options) as? [CFString: Any]
    var width = canvas?[kCGImagePropertyPixelWidth] as? Int ?? 0
    var height = canvas?[kCGImagePropertyPixelHeight] as? Int ?? 0
    for index in 0..<count {
      guard let frame = CGImageSourceCopyPropertiesAtIndex(source, index, options) as? [CFString: Any],
        let w = frame[kCGImagePropertyPixelWidth] as? Int, w > 0,
        let h = frame[kCGImagePropertyPixelHeight] as? Int, h > 0
      else { return 0 }
      width = max(width, w)
      height = max(height, h)
    }
    return cost(width: width, height: height, frames: count)
  }

  static func cost(width: Int, height: Int, frames: Int) -> Int {
    guard (1...8192).contains(width), (1...8192).contains(height), (1...128).contains(frames)
    else { return 0 }
    let pixels = width * height * frames
    return pixels <= 16_777_216 ? pixels : 0
  }
}
