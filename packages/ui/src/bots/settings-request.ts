// A request to show part of a bot's settings from outside the Work pane: "Change model",
// "Change account" and "Connect an account" under a message the gateway couldn't run (#663),
// "Set what it's for" under a bot with no job (#1444), Rules after "Always allow" (#3705) and on a
// run its rules stopped (#4320), a file an answer read (#3867), "Change limit" under the line that
// its runs are used (#4319), a bot's own skills (#4321), and what someone changed of the bot (#3617),
// open the pane's Settings tab on that part.
// The shell registers how it opens the pane; the tab shows the newest request it has not shown
// yet, as `usage/navigation.ts` does for the Usage page. One press and the part is open (#1647):
// the job's field, the model menu or the Change account page, not only the focus moved to it.

import { useSyncExternalStore } from "react";

export type BotSettingsPart =
  | "model"
  | "account"
  | "connect"
  | "job"
  | "rules"
  | "runs-on"
  | "knowledge"
  | "run-limit"
  | "skills"
  | "instructions"
  | "memory"
  | "skill"
  | "mac-level"
  | "fast-mode"
  | "messages"
  | "delete"
  | "personality"
  | "ask-first"
  | "settings";
export type BotSettingsRequest = {
  botId: string;
  part: BotSettingsPart;
  /** For `knowledge`: the file to open on its page. For `skill`: the skill. For `memory`: the item to edit. */
  file?: string;
  seq: number;
};

let request: BotSettingsRequest | null = null;
let seq = 0;
let opener: ((botId: string) => void) | null = null;
const listeners = new Set<() => void>();

export function requestBotSettings(botId: string, part: BotSettingsPart, file?: string): void {
  seq += 1;
  request = { botId, part, ...(file === undefined ? {} : { file }), seq };
  opener?.(botId);
  for (const listener of listeners) listener();
}

/** The job's field, open (`JobRow.tsx`). */
export const JOB_FIELD = '[data-testid="bot-job-field"] textarea';
/** "View personality", the row's one control when the job is a full personality (`JobRow.tsx`). */
export const PERSONALITY_BUTTON = '[data-bs-job="personality"]';

/** The Memory page (`EngineMemory.tsx`). */
const MEMORY_PAGE = '[data-testid="memory-page"]';
/** The switch of Ask before changes (`AskFirstSwitch.tsx`). */
const ASK_FIRST_SWITCH = '[data-testid="bot-ask-first-switch"]';

/** What a control on the settings page is, for a request: there and usable, there and disabled. */
export type ControlState = "usable" | "disabled" | null;

/**
 * Whether the settings page of `botId`, as drawn, settles `request`, where focus goes, and whether
 * that control is pressed: null while it doesn't settle (another bot's page, or its page not drawn
 * yet). A control that opens the part asked for is pressed, as a person would press it, so the part
 * opens in view (`press`): the job's field, the model menu, the Change account page. Otherwise
 * focus goes to the page's heading (the Account page below admin, the Connect page), or, on the
 * first page with no control to take it (a default-model binding has no model menu, and below
 * admin the menu is disabled), stays where it is.
 */
export function settlement(
  request: BotSettingsRequest,
  botId: string,
  control: (selector: string) => ControlState,
): { focus: string | null; press: boolean } | null {
  if (request.botId !== botId) return null;
  const usable = (selector: string) => (control(selector) === "usable" ? selector : null);
  // What the bot is for, on the first page (#1444): its row, once it is drawn, pressed open; its
  // field already open is focused, never pressed.
  if (request.part === "job") {
    const field = usable(JOB_FIELD);
    if (field) return { focus: field, press: false };
    const row = control("[data-bs-job]");
    if (row === null) return null;
    // A full personality's row has only "View personality", which leaves the first page for the
    // Personality page: the request lands on it and never presses it, so the page stays put.
    if (control(PERSONALITY_BUTTON) !== null) return { focus: PERSONALITY_BUTTON, press: false };
    return row === "usable"
      ? { focus: "[data-bs-job]", press: true }
      : { focus: null, press: false };
  }
  // These links only put focus on a control. Never press a switch or a destructive button.
  const controls = {
    "mac-level": '[data-testid="bot-mac-level"] [role="radio"][aria-checked="true"]',
    "fast-mode": '[data-testid="bot-fast-mode-switch"]',
    messages: '[data-testid="bot-messages"] button[aria-haspopup="menu"]',
    delete: '[data-bs="delete-bot"]',
  };
  if (Object.hasOwn(controls, request.part)) {
    const selector = controls[request.part as keyof typeof controls];
    return control(selector) === null ? null : { focus: usable(selector), press: false };
  }
  // The Rules page, from the chat's line after "Always allow", and the page of what someone changed:
  // its heading.
  if (["rules", "instructions", "personality", "skill"].includes(request.part)) {
    const heading = usable("[data-bs-focus]");
    return heading ? { focus: heading, press: false } : null;
  }
  // The bot's own skills, from Settings › Skills: the group's heading.
  if (request.part === "skills") {
    const heading = usable("[data-bs-skills]");
    return heading ? { focus: heading, press: false } : null;
  }
  // Its runs a day; the switch over it, when the limit has been turned off since.
  if (request.part === "run-limit") {
    const shown = ["[data-bs='runs-a-day']", "[data-bs='run-limit']"].find(
      (selector) => control(selector) !== null,
    );
    return shown === undefined ? null : { focus: usable(shown), press: false };
  }
  // The Memory page puts focus on its own heading.
  if (request.part === "memory")
    return control(MEMORY_PAGE) === null ? null : { focus: null, press: false };
  // Ask before changes, or the whole first page, from the line that says who changed them.
  if (request.part === "ask-first" || request.part === "settings") {
    if (control("[data-bs='instructions']") === null) return null;
    const asks = request.part === "ask-first" && usable(ASK_FIRST_SWITCH);
    return { focus: asks || "[data-bs='instructions']", press: false };
  }
  // Choose… for a bot that needs a subscription: its Runs on sheet, open.
  if (request.part === "runs-on") {
    const row = usable("[data-bs='subscription']");
    return row ? { focus: row, press: true } : null;
  }
  // The Knowledge page, from a file under an answer: the page puts focus on the file it opens.
  if (request.part === "knowledge")
    return control("[data-bs-focus]") === null ? null : { focus: null, press: false };
  if (request.part === "connect") {
    const focus = usable("[data-bs-connect]");
    return focus ? { focus, press: false } : null;
  }
  if (request.part === "account") {
    const change = usable("[data-bs='change']");
    if (change) return { focus: change, press: true };
    const heading = usable("[data-bs-focus]");
    return heading ? { focus: heading, press: false } : null;
  }
  const menu = usable('[data-testid="model-select"]');
  if (control("[data-bs='account']") === null) return null;
  return menu ? { focus: menu, press: true } : { focus: null, press: false };
}

/** Forget a request once its part is shown, so a later mount does not show it again. */
export function settleBotSettingsRequest(done: BotSettingsRequest): void {
  if (request?.seq !== done.seq) return;
  request = null;
  for (const listener of listeners) listener();
}

/**
 * How the shell opens the Work pane on `botId`'s Settings tab, from wherever the request came (a
 * failed routine run's Get help is under Routines, with another bot or none selected); returns the
 * way to forget it.
 */
export function setBotSettingsOpener(open: (botId: string) => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

export function useBotSettingsRequest(): BotSettingsRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => request,
  );
}
