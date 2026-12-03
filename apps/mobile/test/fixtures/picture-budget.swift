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
precondition(PictureBudget.allows(png, mime: "image/png"))
precondition(PictureBudget.allows(picture(.jpeg), mime: "image/jpeg"))
precondition(PictureBudget.allows(picture(.gif, frames: 2), mime: "image/gif"))
// A solid two-by-two square, encoded as lossless WebP.
precondition(PictureBudget.allows("UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQmEKUp/+BiOh/AAA=", mime: "image/webp"))
precondition(!PictureBudget.allows(png, mime: "image/gif"))
precondition(!PictureBudget.allows(picture(.gif, frames: 129), mime: "image/gif"))
precondition(PictureBudget.fits(width: 4096, height: 4096, frames: 1))
precondition(!PictureBudget.fits(width: 4096, height: 4096, frames: 2))
precondition(!PictureBudget.fits(width: 8193, height: 1, frames: 1))
print("Picture formats and budgets passed")
