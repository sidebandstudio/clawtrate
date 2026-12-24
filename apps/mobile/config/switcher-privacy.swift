  private var privacyCover: UIView?

  // iOS writes the app switcher's snapshot to the app's container as the scene leaves the front, so
  // only a screen that shows a setup code or another computer's screen is covered then. The rest
  // stays in view, there and behind Control Center (#2185). The names are the React Native
  // testIDs of those screens (Connect.tsx's setup code pages, TaskComputer.tsx's picture and
  // VirtualScreen.tsx's Watch screen picture).
  private static let privateViews: Set<String> = [
    "setup-code-scan", "setup-code-paste", "setup-code-review",
    "phone-computer-picture", "phone-computer-thumbnail",
    "virtual-screen-picture",
  ]

  override func sceneDidEnterBackground(_ scene: UIScene) {
    if let window, Self.showsPrivate(window, in: window) { showPrivacyCover() }
    super.sceneDidEnterBackground(scene)
  }

  override func sceneDidBecomeActive(_ scene: UIScene) {
    removePrivacyCover()
    super.sceneDidBecomeActive(scene)
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    removePrivacyCover()
    super.sceneDidDisconnect(scene)
  }

  private static func showsPrivate(_ view: UIView, in window: UIWindow) -> Bool {
    if view.isHidden || view.alpha < 0.01 { return false }
    if let id = view.accessibilityIdentifier, privateViews.contains(id),
      view.convert(view.bounds, to: window).intersects(window.bounds)
    {
      return true
    }
    return view.subviews.contains { showsPrivate($0, in: window) }
  }

  private func showPrivacyCover() {
    guard let window else { return }
    // Put the cover above the whole window, including presented sheets.
    // UIKit can snapshot it as soon as the lifecycle callback returns.
    UIView.performWithoutAnimation {
      if let privacyCover {
        window.bringSubviewToFront(privacyCover)
        return
      }

      let cover = UIView(frame: window.bounds)
      cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      cover.isOpaque = true
      cover.backgroundColor = UIColor { traits in
        // Match the mobile theme's background in both appearances.
        traits.userInterfaceStyle == .dark
          ? UIColor(red: 16.0 / 255, green: 17.0 / 255, blue: 18.0 / 255, alpha: 1)
          : .white
      }

      let mark = UIImageView(image: UIImage(named: "PrivacyMark"))
      mark.translatesAutoresizingMaskIntoConstraints = false
      mark.contentMode = .scaleAspectFit
      mark.layer.cornerRadius = 16
      mark.clipsToBounds = true
      cover.addSubview(mark)
      NSLayoutConstraint.activate([
        mark.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
        mark.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
        mark.widthAnchor.constraint(equalToConstant: 56),
        mark.heightAnchor.constraint(equalToConstant: 56),
      ])

      window.addSubview(cover)
      cover.layoutIfNeeded()
      privacyCover = cover
    }
  }

  private func removePrivacyCover() {
    privacyCover?.removeFromSuperview()
    privacyCover = nil
  }
