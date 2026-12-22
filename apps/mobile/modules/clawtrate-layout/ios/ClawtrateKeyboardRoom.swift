import ExpoModulesCore
import UIKit

/// React Native content in a SwiftUI form that, while a field in it has the keyboard, scrolls the
/// form until all of it is above the keyboard. The form keeps only its own SwiftUI fields in view,
/// so the bot profile's job editor and its Save stayed under the keyboard (#4620).
final class ClawtrateKeyboardRoom: ExpoView {
  /// Measured from the window's foot: with Prefer Cross-Fade Transitions iOS puts the keyboard's
  /// top at 0 (keyboard-now.ts).
  private var keyboardHeight: CGFloat = 0
  private var revealedSize = CGSize.zero

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(keyboardDidShow(_:)),
      name: UIResponder.keyboardDidShowNotification, object: nil)
    center.addObserver(
      self, selector: #selector(keyboardWillHide),
      name: UIResponder.keyboardWillHideNotification, object: nil)
  }

  @objc private func keyboardDidShow(_ note: Notification) {
    let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue
    keyboardHeight = frame?.cgRectValue.height ?? 0
    reveal()
  }

  @objc private func keyboardWillHide() {
    keyboardHeight = 0
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // A field that grows a line keeps that line above the keyboard.
    guard bounds.size != revealedSize else { return }
    revealedSize = bounds.size
    reveal()
  }

  private func reveal() {
    guard keyboardHeight > 0, let window, Self.holdsFocus(self) else { return }
    var ancestor = superview
    while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
    guard let scroll = ancestor as? UIScrollView else { return }
    let gap: CGFloat = 12
    let inset = scroll.adjustedContentInset
    let shown = scroll.convert(scroll.bounds, to: window)
    let top = shown.minY + inset.top + gap
    let bottom = min(shown.maxY, window.bounds.maxY - keyboardHeight) - gap
    let mine = convert(bounds, to: window)
    // As the new bot's job field: all of it, or its foot, where the typing is, when it's taller.
    let above = mine.minY - top
    let below = mine.maxY - bottom
    let shift = mine.height > bottom - top ? below : above < 0 ? above : max(0, below)
    let lowest = -inset.top
    let highest = max(lowest, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
    let y = min(max(scroll.contentOffset.y + shift, lowest), highest)
    guard y != scroll.contentOffset.y else { return }
    scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: y), animated: true)
  }

  private static func holdsFocus(_ view: UIView) -> Bool {
    view.isFirstResponder || view.subviews.contains(where: holdsFocus)
  }
}
