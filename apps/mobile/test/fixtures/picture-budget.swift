// Small images encoded here exercise ImageIO without allocating any large pictures.
func picture(_ type: UTType, frames: Int = 1) -> String {
  let pixels = CGContext(data: nil, width: 4, height: 4, bitsPerComponent: 8, bytesPerRow: 16,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  let output = NSMutableData()
  let dest = CGImageDestinationCreateWithData(output, type.identifier as CFString, frames, nil)!
  for i in 0..<frames {
    pixels.setFillColor(red: CGFloat(i % 2), green: 0.4, blue: 0.6, alpha: 1)
    pixels.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
    CGImageDestinationAddImage(dest, pixels.makeImage()!, nil)
  }
  precondition(CGImageDestinationFinalize(dest))
  return (output as Data).base64EncodedString()
}

let png = picture(.png)
precondition(PictureBudget.pixels(png, mime: "image/png") == 16)
precondition(PictureBudget.pixels(picture(.jpeg), mime: "image/jpeg") == 16)
precondition(PictureBudget.pixels(picture(.gif, frames: 2), mime: "image/gif") == 32)
// A solid two-by-two square, encoded as lossless WebP.
precondition(PictureBudget.pixels("UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQmEKUp/+BiOh/AAA=", mime: "image/webp") == 4)
precondition(PictureBudget.pixels(png, mime: "image/gif") == 0)
precondition(PictureBudget.pixels(picture(.gif, frames: 129), mime: "image/gif") == 0)
precondition(PictureBudget.cost(width: 4096, height: 4096, frames: 1) == 16777216)
precondition(PictureBudget.cost(width: 4096, height: 4096, frames: 2) == 0)
precondition(PictureBudget.cost(width: 8193, height: 1, frames: 1) == 0)
print("Picture formats and budgets passed")
