import type { SettingTarget } from "../setting-refusal.ts";
import {
  PLACE_LABELS,
  placeAddress,
  SETTING_LABELS,
  settingAddress,
} from "../wire/setting-link.ts";

/** A second text block for the bot. The action card keeps just the refusal. */
export function settingLink(engine: string, ownBot: string, target: SettingTarget): string {
  if ("place" in target) {
    const address = placeAddress({ ...target, engine });
    return address ? `End your reply with [${PLACE_LABELS[target.place]}](${address})` : "";
  }
  const address = settingAddress({ engine, botId: ownBot, ...target });
  return `End your reply with [${SETTING_LABELS[target.part]}](${address})`;
}
