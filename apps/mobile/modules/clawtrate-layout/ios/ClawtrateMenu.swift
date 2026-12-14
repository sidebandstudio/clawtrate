import ExpoModulesCore
import UIKit

struct ClawtrateMenuRow: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var subtitle: String?
  @Field var symbol: String = ""
  @Field var destructive: Bool = false
}

struct ClawtrateMenuOffer: Record {
  @Field var offer: Int = 0
  @Field var rows: [ClawtrateMenuRow] = []
}

@MainActor
enum ClawtrateMenu {
  private static var current: UUID?

  static func make(
    offer: @escaping () -> ClawtrateMenuOffer?,
    choose: @escaping (String, Int) -> Void
  ) -> UIMenu {
    let menu = UIMenu(children: [UIDeferredMenuElement.uncached { complete in
      guard let offer = offer() else {
        complete([])
        return
      }
      let ticket = UUID()
      current = ticket
      complete(offer.rows.map { row in
        let action = UIAction(
          title: row.title,
          image: UIImage(systemName: row.symbol),
          attributes: row.destructive ? .destructive : []
        ) { _ in
          guard current == ticket else { return }
          current = nil
          choose(row.id, offer.offer)
        }
        action.subtitle = row.subtitle
        return action
      })
    }])
    menu.preferredElementSize = .large
    return menu
  }
}

public final class ClawtrateMenuButtonModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateMenuButton")
    View(ClawtrateMenuButtonView.self) {
      Events("onChoose")
      Prop("menu") { (view: ClawtrateMenuButtonView, offer: ClawtrateMenuOffer) in
        view.offer = offer
      }
      Prop("rowMenu") { (view: ClawtrateMenuButtonView, enabled: Bool) in
        view.button.isHidden = enabled
        if enabled {
          if view.rowInteraction.view == nil { view.addInteraction(view.rowInteraction) }
        } else {
          view.removeInteraction(view.rowInteraction)
        }
      }
      Prop("back") { (view: ClawtrateMenuButtonView, back: Bool) in
        view.button.accessibilityIdentifier = back ? "back" : "chat-more"
        view.button.showsMenuAsPrimaryAction = !back
        view.button.setImage(UIImage(systemName: back ? "chevron.backward" : "ellipsis"), for: .normal)
      }
      Prop("tint") { (view: ClawtrateMenuButtonView, color: UIColor) in
        view.button.tintColor = color
      }
      Prop("buttonLabel") { (view: ClawtrateMenuButtonView, label: String) in
        view.button.accessibilityLabel = label
      }
      Prop("focus") { (view: ClawtrateMenuButtonView, focus: Bool) in
        if focus {
          DispatchQueue.main.async { [weak view] in
            guard let view, view.window != nil else { return }
            UIAccessibility.post(notification: .layoutChanged, argument: view.button)
          }
        }
      }
    }
  }
}

final class ClawtrateMenuButtonView: ExpoView, UIContextMenuInteractionDelegate {
  lazy var rowInteraction = UIContextMenuInteraction(delegate: self)

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard offer?.rows.isEmpty == false else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      self?.button.menu
    }
  }

  let onChoose = EventDispatcher()
  let button = UIButton(type: .system)
  var offer: ClawtrateMenuOffer? {
    didSet { button.isEnabled = offer?.rows.isEmpty == false }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    button.accessibilityIdentifier = "chat-more"
    button.setImage(
      UIImage(systemName: "ellipsis", withConfiguration: UIImage.SymbolConfiguration(pointSize: 17)),
      for: .normal
    )
    button.addAction(UIAction { [weak self] _ in
      guard let self, !self.button.showsMenuAsPrimaryAction else { return }
      self.onChoose(["id": "back", "offer": 0])
    }, for: .touchUpInside)
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    button.menu = ClawtrateMenu.make(offer: { [weak self] in
      guard let self, let window = self.window else { return nil }
      window.endEditing(true)
      return self.offer
    }, choose: { [weak self] id, offer in
      guard let self, self.window != nil else { return }
      self.onChoose(["id": id, "offer": offer])
    })
    button.isEnabled = false
    addSubview(button)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds
  }
}
