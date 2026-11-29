import type { ClientOptions } from "@clawtrate/core";

/**
 * The app's one client (`runtime.ts`): it reads, sends, stops and answers, and asks for nothing
 * at the admin tier (`interactiveOnly`). Clawtrate's section in the bots' instructions is the
 * desktop's to keep: it needs admin, which this app never holds.
 */
export const PHONE_CLIENT: ClientOptions = { interactiveOnly: true, keepGuides: false };
