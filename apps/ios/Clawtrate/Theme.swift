import CoreText
import SwiftUI

// The design's tokens, as apps/mobile/src/theme/tokens.ts names them. The accent is the logo's
// (tools/brand), the same pair the other apps use.
enum Theme {
  static let code = Color(light: 0x111213, 0.06, dark: 0xffffff, 0.08)
  static let text = Color(light: 0x111213, dark: 0xf3f3f2)
  static let muted = Color(light: 0x55575b, dark: 0xb4b6b9)
  static let faint = Color(light: 0x606266, dark: 0x9d9fa2)
  static let accent = Color(light: 0x0a6e5c, dark: 0x3ee6c1)
  static let accentOn = Color(light: 0xffffff, dark: 0x04261f)
  static let accentSoft = Color(light: 0x0a6e5c, 0.1, dark: 0x3ee6c1, 0.12)

  static let space1: CGFloat = 4
  static let space2: CGFloat = 8
  static let space3: CGFloat = 12
  static let space4: CGFloat = 16
  static let radiusSm: CGFloat = 10
  static let radiusMd: CGFloat = 14
  static let radiusLg: CGFloat = 18
  static let tapMin: CGFloat = 44

  /// Figtree at the phone's sizes, scaled with Dynamic Type.
  static func font(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
    let name =
      switch weight {
      case .semibold, .bold, .heavy, .black: "Figtree-SemiBold"
      case .medium: "Figtree-Medium"
      default: "Figtree-Regular"
      }
    return .custom(name, size: size, relativeTo: style)
  }

  static let body = font(17)
  static let mono = Font.custom("JetBrainsMono-Regular", size: 14, relativeTo: .callout)

  /// The fonts ship in the app's bundle and are registered at launch, so Info.plist needs no list.
  static func registerFonts() {
    let urls = Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? []
    CTFontManagerRegisterFontURLs(urls as CFArray, .process, true, nil)
  }
}

extension Color {
  // SwiftUI resolves colours off the main thread too, so the provider must not be main-actor bound.
  nonisolated init(light: UInt32, _ lightAlpha: CGFloat = 1, dark: UInt32, _ darkAlpha: CGFloat = 1) {
    self.init(
      uiColor: UIColor { @Sendable traits in
        let (hex, alpha) = traits.userInterfaceStyle == .dark ? (dark, darkAlpha) : (light, lightAlpha)
        return UIColor(
          red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
          blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
      })
  }
}
