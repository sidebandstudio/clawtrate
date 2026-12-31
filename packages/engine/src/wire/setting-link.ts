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
  personality: "Open Personality",
} as const;

export type SettingLink = {
  engine: string;
  part: keyof typeof SETTING_LABELS;
  botId: string;
  skill?: string;
};

const segment = (value: string) =>
  encodeURIComponent(value).replaceAll("(", "%28").replaceAll(")", "%29");

export function settingAddress({ engine, part, botId, skill }: SettingLink): string {
  return `clawtrate-setting:${part}/${segment(engine)}/${segment(botId)}${skill === undefined ? "" : "/" + segment(skill)}`;
}

export function parseSettingAddress(value: string): SettingLink | null {
  if (!value.startsWith("clawtrate-setting:") || value.length > 4096) return null;
  const [part, engine, bot, skill, extra] = value.slice("clawtrate-setting:".length).split("/");
  if (
    !part ||
    !Object.hasOwn(SETTING_LABELS, part) ||
    !engine ||
    !bot ||
    extra !== undefined ||
    (part === "shared-skill") !== (skill !== undefined) ||
    skill === ""
  )
    return null;
  try {
    const link = {
      engine: decodeURIComponent(engine),
      part: part as SettingLink["part"],
      botId: decodeURIComponent(bot),
      ...(skill !== undefined && { skill: decodeURIComponent(skill) }),
    };
    if (/[\p{Cc}]/u.test(link.engine + link.botId + (link.skill ?? ""))) return null;
    return settingAddress(link) === value ? link : null;
  } catch {
    return null;
  }
}
