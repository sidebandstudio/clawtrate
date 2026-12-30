// Starting words for New team. Only the ordinary team settings go to the engine.
import type { Bot } from "@clawtrate/core";
import { messagingRule } from "../bots/rule-words.ts";
import { canReach } from "./LeadPermission.tsx";

export const READY_TEAMS = [
  {
    name: "Research and write",
    goal: "Write a clear draft and show where the facts came from.",
    lead: "Write the draft, cite sources and flag uncertain claims.",
    helper: "Find reliable sources and check each claim against them.",
    example: "Write a guide to growing herbs indoors. Link to sources.",
  },
  {
    name: "Look after my website",
    goal: "Find problems on my website and suggest fixes for me to review.",
    lead: "Suggest fixes for visitors. Don't publish changes.",
    helper: "Check for broken links, unclear wording and missing steps.",
    example: "Ask for my home page. Can visitors find how to reach me?",
  },
  {
    name: "Plan a trip",
    goal: "Make a day-by-day plan that fits my dates and budget.",
    lead: "Plan an itinerary with costs. Leave bookings to me.",
    helper: "Compare travel times, prices and opening hours.",
    example: "Plan a weekend in Lisbon. Ask for my dates and budget.",
  },
] as const;

export type ReadyTeam = (typeof READY_TEAMS)[number];

/** Keep a first pick as the lead. Leave the choice to the person if no helper fits. */
export function readyPair(bots: readonly Bot[], picked: readonly string[]) {
  const available = bots.filter(
    (bot) =>
      !bot.arriving &&
      !bot.missingFolder &&
      !bot.needsSubscription &&
      !bot.needsModel &&
      !bot.cantChat,
  );
  for (const lead of available) {
    if ((picked.length && lead.id !== picked[0]) || messagingRule(lead) === "off") continue;
    const helper = available.find((bot) => bot.id !== lead.id && canReach(lead, bot));
    if (helper) return [lead.id, helper.id];
  }
  return null;
}
