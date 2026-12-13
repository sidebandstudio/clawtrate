enum VerticalBarInstallation {
  // The current edge can be unspecified on an unfolded Duo in portrait.
  // A confirmed hinge identifies the device independently of its current posture.
  static func shouldInstall(hingeConfirmed: Bool, installed: Bool) -> Bool {
    hingeConfirmed && !installed
  }
}
