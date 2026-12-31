// What Settings › Notifications says. Pure, so the phone can take them too.

export const NOTIFICATIONS_PAGE_WORDS = {
  bots: "Bots",
  quiet: "Quiet hours",
  quietLine: "Pause notifications during these hours.",
  quietNotPhone: "Quiet hours here don't apply to your iPhone.",
  from: "From",
  until: "Until",
  /** The iPhone's: it sends nothing of its own when its quiet hours end, so it promises nothing then. */
  phoneQuietLine: "Pauses notifications during these hours. What needs you waits in Clawtrate.",
  iphone: "Your iPhone",
  iphoneRow: "Phone notifications",
  iphoneLine: "You control these notifications on your iPhone.",
} as const;
