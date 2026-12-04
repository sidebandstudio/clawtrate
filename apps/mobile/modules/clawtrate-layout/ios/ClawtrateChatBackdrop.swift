import ExpoModulesCore
import UIKit

public final class ClawtrateChatBackdropModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateChatBackdrop")
    View(ClawtrateChatBackdropView.self) {
      Prop("appearance") { (view: ClawtrateChatBackdropView, appearance: String) in
        view.appearance = appearance
      }
      Prop("fadeHeight") { (view: ClawtrateChatBackdropView, height: Double) in
        view.fadeHeight = CGFloat(height)
      }
    }
  }
}

// See apps/mobile/licenses/mobile-layout.txt.
final class ClawtrateChatBackdropView: ExpoView {
  var appearance = "dark" {
    didSet {
      effectView.effect = UIBlurEffect(
        style: appearance == "light" ? .systemMaterialLight : .systemMaterialDark)
    }
  }
  var fadeHeight: CGFloat = 0 { didSet { setNeedsLayout() } }

  private let effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterialDark))
  private let fadeView = UIView()
  private let fadeLayer = CAGradientLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    fadeLayer.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
    fadeView.layer.addSublayer(fadeLayer)
    effectView.mask = fadeView
    addSubview(effectView)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    effectView.frame = bounds
    fadeView.frame = bounds
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fadeLayer.frame = bounds
    let fadeStart = bounds.height > 0 ? max(0, 1 - fadeHeight / bounds.height) : 0
    fadeLayer.locations = [0, NSNumber(value: Double(fadeStart)), 1]
    CATransaction.commit()
  }
}
