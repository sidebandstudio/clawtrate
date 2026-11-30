// New bot's first message (#1444): made by the dialog's Create, sent once in the new bot's main
// conversation as soon as it is open, on the connection the dialog was read on.

import { cleanJob, setupMessage, type BridgeCommand, type GatewayStamp } from "@clawtrate/core";

export type SetupAsk = {
  botId: string;
  /** The message, as it is sent and shown (`setupMessage`). */
  text: string;
  /** Where New bot was read; null when it is not to be sent by itself. */
  stamp: GatewayStamp | null;
  /** `send` waits for the conversation; `unasked` shows the line with its button. */
  state: "send" | "sending" | "unasked";
};

/** The job field's example (New bot). */
export const JOB_EXAMPLE = "For example: keeps my reading list and tells me what to read next";
/** New bot's button on its last step: it makes the bot and asks it to set itself up. */
export const CREATE_AND_SET_UP = "Create and set up";
/** The line a bot made with New bot shows when its first message wasn't sent. */
export const notAskedWords = (bot: string) => `${bot} hasn't been asked to set itself up yet.`;
/** Its button. */
export const askWords = (bot: string) => `Ask ${bot} to set up`;

/** Whether New bot may go past the job: never without one. */
export const jobGiven = (job: string) => cleanJob(job) !== "";

/**
 * What a bot made with New bot opens with: its first message, to send on the connection the
 * dialog was read on (`stamp`), or, with no stamp, the line that it hasn't been asked yet.
 */
export function setupAskFor(
  botId: string,
  job: string,
  stamp: GatewayStamp | null,
): SetupAsk | undefined {
  if (!jobGiven(job)) return undefined;
  return { botId, text: setupMessage(job), stamp, state: stamp ? "send" : "unasked" };
}

/**
 * Send the first message once: on the dialog's connection for an ask that waits (`send`), on the
 * one a press of its button is made on (`now`) for one that wasn't sent. What it leaves: nothing
 * once sent, the line when it was refused or there was nowhere to send it. Never tried again.
 */
export async function sendSetup(
  ask: SetupAsk,
  key: string,
  now: GatewayStamp | null,
  invoke: (command: Extract<BridgeCommand, { type: "sendSetupMessage" }>) => Promise<unknown>,
): Promise<SetupAsk | null> {
  const unasked: SetupAsk = { ...ask, state: "unasked" };
  if (ask.state === "sending") return ask;
  const stamp = ask.state === "send" ? ask.stamp : now;
  if (!stamp || stamp.gatewayId === null) return unasked;
  try {
    await invoke({ type: "sendSetupMessage", key, text: ask.text, stamp });
    return null;
  } catch {
    return unasked;
  }
}
