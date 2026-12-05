import { readModelConfig, readModelDefaults, validDefaultsAnswer } from "./accounts.ts";
import { cutText } from "./bounds.ts";
import { readFastMode } from "./fast-mode.ts";
import { asRecord } from "./mapping.ts";

const str = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);

export const INSTRUCTION_FILES = ["AGENTS.md", "SOUL.md"] as const;
export type InstructionFile = (typeof INSTRUCTION_FILES)[number];

export function profileText(value: string, max = 64 * 1024) {
  const text = cutText(value, max);
  return { text, cut: text !== value };
}

export function profileSettings(answer: unknown, botId: string) {
  if (!validDefaultsAnswer(answer)) throw new Error("The gateway did not return valid settings.");
  const config = asRecord(answer)?.config;
  const agents = asRecord(asRecord(config)?.agents);
  const bot = asRecord(asRecord(agents?.entries)?.[botId]);
  const defaults = readModelDefaults(config);
  const ownModel = readModelConfig(bot?.model).primary;
  return {
    model: profileText(ownModel ?? defaults.primary ?? "", 512),
    hasOwnModel: ownModel !== null,
    fast: readFastMode(bot?.fastModeDefault),
    gatewayFast: defaults.fast ?? null,
    effort: profileText(
      str(bot?.thinkingDefault) ?? str(bot?.reasoningDefault) ?? defaults.thinking ?? "",
      128,
    ),
  };
}

export function profileInstruction(answer: unknown, botId: string, name: InstructionFile) {
  const read = asRecord(answer);
  const file = asRecord(read?.file);
  if (read?.agentId !== botId || file?.name !== name)
    throw new Error("The gateway did not return the instruction file.");
  if (file.missing === true) return null;
  if (typeof file.content !== "string")
    throw new Error("The gateway did not return the instruction text.");
  const text = profileText(file.content);
  return { ...text, cut: text.cut || file.truncated === true };
}

export function profileSkills(answer: unknown, botId: string) {
  const report = asRecord(answer);
  if (report?.agentId !== botId || !Array.isArray(report.skills))
    throw new Error("The gateway did not return this bot's skills.");
  const rows = new Map<
    string,
    {
      key: string;
      name: ReturnType<typeof profileText>;
      description: ReturnType<typeof profileText>;
      enabled: boolean | null;
      hasCard: boolean;
      path: string | null;
    }
  >();
  for (const entry of report.skills.slice(0, 256)) {
    const skill = asRecord(entry);
    const key = str(skill?.skillKey);
    const name = str(skill?.name);
    if (!skill || !key || key.length > 512 || !name || rows.has(key)) continue;
    const { disabled, blockedByAllowlist } = skill;
    const enabled =
      disabled === true || blockedByAllowlist === true
        ? false
        : disabled === false && blockedByAllowlist === false
          ? true
          : null;
    const path = str(skill.filePath);
    rows.set(key, {
      key,
      name: profileText(name, 256),
      description: profileText(str(skill.description) ?? "", 2048),
      enabled,
      hasCard: asRecord(skill.skillCard) !== null,
      path: path && path.length <= 4096 && !path.startsWith("node://") ? path : null,
    });
  }
  return { rows: [...rows.values()], truncated: report.skills.length > 256 };
}

export function profileSkillCard(answer: unknown, key: string) {
  const card = asRecord(answer);
  if (card?.skillKey !== key || typeof card.content !== "string")
    throw new Error("The gateway did not return this skill's instructions.");
  const text = profileText(card.content);
  return { ...text, cut: text.cut || card.truncated === true };
}

export function profileSkillFile(answer: unknown, path: string) {
  const file = asRecord(answer);
  if (file?.path !== path || typeof file.content !== "string")
    throw new Error("The gateway did not return this skill's instructions.");
  const text = profileText(file.content);
  return { ...text, cut: text.cut || file.truncated === true };
}
