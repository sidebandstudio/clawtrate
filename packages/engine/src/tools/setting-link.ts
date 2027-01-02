import type { SettingTarget } from "../setting-refusal.ts";
import { placeLink, SETTING_LABELS, settingAddress } from "../wire/setting-link.ts";

/** A second text block for the bot. The action card keeps just the refusal. */
export function settingLink(engine: string, ownBot: string, target: SettingTarget): string {
  if ("place" in target) {
    const link = placeLink({ ...target, engine });
    return link ? `End your reply with ${link}` : "";
  }
  const address = settingAddress({ engine, botId: ownBot, ...target });
  return `End your reply with [${SETTING_LABELS[target.part]}](${address})`;
}
