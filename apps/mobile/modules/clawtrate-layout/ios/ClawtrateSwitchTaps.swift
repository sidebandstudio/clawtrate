import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Since iOS 26 a switch takes a tap through its own long press, which begins on a 10 ms timer. When
/// the main thread is busy as the finger lands, the lift can be handled before that timer, and the
/// switch drops the tap without a word (#4547). This recognizer watches each touch in the window
/// without taking part, and makes the change for a tap the switch dropped, so one press is one change.
final class ClawtrateSwitchTaps: UIGestureRecognizer, UIGestureRecognizerDelegate {
  private weak var pressed: UISwitch?
  private var start = CGPoint.zero

  static func install(in window: UIWindow) {
    guard #available(iOS 26.0, *),
      !(window.gestureRecognizers ?? []).contains(where: { $0 is ClawtrateSwitchTaps })
    else { return }
    let taps = ClawtrateSwitchTaps(target: nil, action: nil)
    taps.cancelsTouchesInView = false
    taps.delaysTouchesEnded = false
    taps.delegate = taps
    window.addGestureRecognizer(taps)
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    var view = touches.first?.view
    while let current = view, !(current is UISwitch) { view = current.superview }
    guard touches.count == 1, event.allTouches?.count == 1, let found = view as? UISwitch,
      found.isEnabled
    else {
      state = .failed
      return
    }
    pressed = found
    start = touches.first!.location(in: nil)
  }

  // A drag that strays and comes back is still a drag, not a tap.
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let at = touches.first?.location(in: nil), hypot(at.x - start.x, at.y - start.y) >= 10
    else { return }
    state = .failed
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    defer { state = .failed }
    // A row replaced during the press takes its switch out of this window.
    guard let pressed, pressed.isEnabled, pressed.window === view,
      let end = touches.first?.location(in: nil), hypot(end.x - start.x, end.y - start.y) < 10
    else { return }
    var views: [UIView] = [pressed]
    var recognizers: [UIGestureRecognizer] = []
    while let view = views.popLast() {
      views += view.subviews
      recognizers += view.gestureRecognizers ?? []
    }
    // The switch has the tap if its long press began, or anything of its own recognized. A finger
    // that stops a moving list begins the list's pan, which fails the long press: that is no tap.
    // Only pans count, since React Native's touch handler begins on every touch.
    guard recognizers.contains(where: { $0 is UILongPressGestureRecognizer }),
      !recognizers.contains(where: { [.began, .changed, .ended].contains($0.state) }),
      !(touches.first?.gestureRecognizers ?? []).contains(where: {
        $0 is UIPanGestureRecognizer && [.began, .changed, .ended, .cancelled].contains($0.state)
      })
    else { return }
    pressed.setOn(!pressed.isOn, animated: true)
    pressed.sendActions(for: .valueChanged)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    state = .failed
  }

  override func reset() {
    pressed = nil
  }

  override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { true }
}
