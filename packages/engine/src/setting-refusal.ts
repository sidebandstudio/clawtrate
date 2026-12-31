import { SETTING_LABELS, type SettingLink } from "./wire/setting-link.ts";
import type { Payload } from "./types.ts";

export type SettingTarget = Pick<SettingLink, "part"> &
  Partial<Pick<SettingLink, "botId" | "skill" | "routineId">>;

/** The decision and the tool use the same refusal. Only a committed decision stores its detail. */
export function settingRefusal(refused: string, setting: SettingTarget) {
  return { refused, refusedDetail: { setting } };
}

/** Receipts also carry unrelated details. Nothing about a setting is inferred from their words. */
export function settingIn(detail: Payload | null | undefined): SettingTarget | undefined {
  const target = detail?.setting;
  if (!target || typeof target !== "object") return;
  const { part, botId, skill, routineId } = target as Partial<SettingTarget>;
  if (typeof part !== "string" || !Object.hasOwn(SETTING_LABELS, part)) return;
  if (botId !== undefined && (typeof botId !== "string" || !botId)) return;
  if (part === "shared-skill" ? typeof skill !== "string" || !skill : skill !== undefined) return;
  if (part === "routine" ? typeof routineId !== "string" || !routineId : routineId !== undefined)
    return;
  return {
    part,
    ...(botId && { botId }),
    ...(skill && { skill }),
    ...(routineId && { routineId }),
  };
}
