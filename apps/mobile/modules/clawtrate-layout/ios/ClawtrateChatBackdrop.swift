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
      let light = appearance == "light"
      effectView.effect = UIBlurEffect(style: light ? .systemMaterialLight : .systemMaterialDark)
      effectView.contentView.backgroundColor = (light ? UIColor.white : UIColor.black)
        .withAlphaComponent(0.64)
    }
  }
  var fadeHeight: CGFloat = 0 { didSet { setNeedsLayout() } }

  private let effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterialDark))
  private let fadeView = UIView()
  private let fadeLayer = CAGradientLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    effectView.contentView.backgroundColor = UIColor.black.withAlphaComponent(0.64)
    fadeLayer.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
    fadeView.layer.addSublayer(fadeLayer)
    addSubview(effectView)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    effectView.frame = bounds
    fadeView.frame = bounds
    fadeLayer.frame = bounds
    let fadeStart = bounds.height > 0 ? max(0, 1 - fadeHeight / bounds.height) : 0
    fadeLayer.locations = [0, NSNumber(value: Double(fadeStart)), 1]
    // UIKit copies the mask on assignment. Give it the new bounds and gradient together.
    effectView.mask = nil
    effectView.mask = fadeView
    CATransaction.commit()
  }
}
