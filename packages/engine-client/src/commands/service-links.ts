// Linking a bot to Slack or Discord (#4187). No engine offers either yet, so each command is
// refused as one the engine doesn't answer, and Settings, which shows them only where the engine
// says it offers them, shows nothing to press.
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";

const notOffered = (): Promise<never> => Promise.reject(new NotAvailable());

export const SERVICE_LINK_COMMANDS = {
  startServiceLink: notOffered,
  cancelServiceLink: notOffered,
  confirmServiceLink: notOffered,
  changeServiceLinkBot: notOffered,
  setServiceLinkUse: notOffered,
  setServiceLinkRead: notOffered,
  readServiceChannels: notOffered,
  changeServiceLinkPlace: notOffered,
  retryServiceLinks: notOffered,
  unlinkService: notOffered,
} satisfies Handlers;
