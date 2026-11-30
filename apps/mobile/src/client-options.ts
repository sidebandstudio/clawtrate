import type { ClientOptions } from "@clawtrate/core";

/**
 * The app's one client (`runtime.ts`): it reads, sends, stops and answers, and asks for, uses and
 * keeps nothing at the admin tier (`interactiveOnly`). It stops a run only when the person taps
 * Stop, and what follows from that Stop (`unattendedStops`). Clawtrate's section in the bots'
 * instructions is the desktop's to keep: it needs admin, which this app never holds. Its "/" menu
 * attaches no library skill to a task, so it is given none to attach (`attachesSkills`).
 */
export const PHONE_CLIENT: ClientOptions = {
  interactiveOnly: true,
  taskModelSettings: true,
  usageOnDemand: true,
  blockSwitchWhileMessagesWait: true,
  unattendedStops: false,
  keepGuides: false,
  attachesSkills: false,
};
