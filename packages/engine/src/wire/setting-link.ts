/** A reply may point at a control. No URL can give the control a value. */
export const SETTING_LABELS = {
  "mac-level": "Open View and control",
  "ask-first": "Open Ask before changes",
  "run-limit": "Open Runs a day",
  "week-limit": "Open Weekly limit",
  "fast-mode": "Open Fast mode",
  rules: "Open Rules",
  "shared-skill": "Open Shared skill",
  delete: "Open Delete bot",
  messages: "Open Messages from other bots",
  "runs-on": "Open Runs on",
  routine: "Open in Routines",
  personality: "Open Personality",
} as const;

export type SettingLink = {
  engine: string;
  part: keyof typeof SETTING_LABELS;
  botId: string;
  skill?: string;
  routineId?: string;
};

const segment = (value: string) =>
  encodeURIComponent(value).replaceAll("(", "%28").replaceAll(")", "%29");

export function settingAddress({ engine, part, botId, skill, routineId }: SettingLink): string {
  const item = part === "routine" ? routineId : skill;
  return `clawtrate-setting:${part}/${segment(engine)}/${segment(botId)}${item === undefined ? "" : "/" + segment(item)}`;
}

export function parseSettingAddress(value: string): SettingLink | null {
  if (!value.startsWith("clawtrate-setting:") || value.length > 4096) return null;
  const [part, engine, bot, item, extra] = value.slice("clawtrate-setting:".length).split("/");
  if (
    !part ||
    !Object.hasOwn(SETTING_LABELS, part) ||
    !engine ||
    !bot ||
    extra !== undefined ||
    (part === "shared-skill" || part === "routine") !== (item !== undefined) ||
    item === ""
  )
    return null;
  try {
    const link = {
      engine: decodeURIComponent(engine),
      part: part as SettingLink["part"],
      botId: decodeURIComponent(bot),
      ...(part === "shared-skill" && { skill: decodeURIComponent(item!) }),
      ...(part === "routine" && { routineId: decodeURIComponent(item!) }),
    };
    if (/[\p{Cc}]/u.test(link.engine + link.botId + (link.skill ?? link.routineId ?? "")))
      return null;
    return settingAddress(link) === value ? link : null;
  } catch {
    return null;
  }
}
