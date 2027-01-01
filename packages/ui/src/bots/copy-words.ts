// The words of Duplicate <Bot> (docs/design/bots.md section 24, F-048): who may duplicate, the
// copy's name, and how the dialog ends; each row's word of a copy's result, from what the read
// after its write returned (`CopyResult.tsx`). Every sentence a person reads is here, so each is
// tested by its words.

import {
  nameTaken,
  retryable,
  type Bot,
  type ConnectionState,
  type CopyPlan,
  type CopyRow,
  type GatewayAccount,
  type WorkMachine,
} from "@clawtrate/core";
import { OWNER_DOES, runsComputer } from "../access.ts";
import { atStart, engineMachine } from "../format.ts";
import { awayLine } from "./works-on-words.ts";
import { EFFORT_LABEL } from "./words.ts";

/** Whether this connection can duplicate: offline and below admin are said, never offered. */
export type CopyOffer = "offline" | "needs-admin" | "ready";

export function copyOffer(connection: Pick<ConnectionState, "status" | "canManage">): CopyOffer {
  if (connection.status !== "connected") return "offline";
  if (!connection.canManage) return "needs-admin";
  return "ready";
}

/** Why Duplicate… isn't offered, behind its "i"; null when it is. */
export function copyUnavailable(name: string, offer: CopyOffer, on?: string): string | null {
  if (offer === "offline")
    return `Not connected to ${on ?? "the gateway"}. Duplicating ${name} needs the connection.`;
  if (offer === "needs-admin") return `Duplicating ${name} needs admin access.`;
  return null;
}

/** Why Duplicate… isn't offered for this bot on this connection, or null when it is. */
export function duplicateReason(
  bot: Pick<Bot, "name" | "worksOn" | "createdAt" | "botSequence">,
  connection: ConnectionState,
  machines?: readonly WorkMachine[],
): string | null {
  const why = copyUnavailable(bot.name, copyOffer(connection), engineMachine(connection));
  if (why || bot.worksOn === undefined) return why;
  if (!runsComputer(connection)) return OWNER_DOES;
  const machine = machines?.find((each) => each.id === bot.worksOn);
  if (!machine?.canDuplicate)
    return `${bot.name} works on another computer, so Clawtrate can't duplicate it yet.`;
  if (connection.engine && (bot.createdAt === undefined || bot.botSequence === undefined))
    return `Clawtrate can't verify when ${bot.name} was created. Reconnect and try again.`;
  return !machine.connected || machine.twoConnected ? awayLine(machine) : null;
}

export const NAME_LABEL = "Name of the copy";

/** "<Bot> copy", or with the first number that none of `bots` has after it. */
export function defaultCopyName(name: string, bots: readonly Pick<Bot, "id" | "name">[]): string {
  const first = `${name} copy`;
  let free = first;
  for (let n = 2; nameTaken(bots, "", free); n += 1) free = `${first} ${n}`;
  return free;
}

/** The account a model names, as the person knows it: its label, or its name after the provider. */
export function accountName(id: string, accounts: GatewayAccount[]): string {
  const found = accounts.find((account) => account.id === id);
  return found?.label ?? id.slice(id.indexOf(":") + 1);
}

/** What a row is about, as the dialog lists it. */
export function rowLabel(row: Pick<CopyRow, "key">, copyName: string): string {
  switch (row.key) {
    case "made":
      return `Made ${copyName}`;
    case "identity":
      return "Its name, in IDENTITY.md";
    case "picture":
      return "Picture";
    case "label":
      return "Label";
    case "model":
      return "Model";
    case "fallbacks":
      return "Fallback list: none";
    case "effort":
      return EFFORT_LABEL;
    case "tools":
      return "Tool permissions";
    case "skills":
      return "Skills";
    case "job":
      return "What it's for";
    default:
      return row.key;
  }
}

/** A row's word, from what the read after its write returned. */
export function rowWord(row: CopyRow): string {
  if (row.key === "made")
    return row.status === "written"
      ? "Listed"
      : row.status === "changed"
        ? "Not listed"
        : "Couldn't check";
  switch (row.status) {
    case "written":
      return "Written";
    case "starting":
      return `Still has ${row.start ?? "its starting value"}`;
    case "changed":
      return "Changed on the gateway";
    case "unchecked":
      return "Couldn't check";
    case "no-source":
      return "No source file. Left the new bot's starting file";
    case "too-large":
      return "Too large to copy";
  }
}

/** "Review change": the value the gateway has, beside the one chosen. */
export const reviewLines = (row: CopyRow): string[] => [
  `On the gateway: ${row.observed ?? "a value Clawtrate didn't read"}`,
  `Chosen: ${row.requested}`,
];

export const ROWS_LEAD = "Each row is what the gateway returned when Clawtrate read it back.";

/** Rows that don't read back as chosen: every row but those written or left as the source has. */
export const unsettled = (plan: CopyPlan): CopyRow[] =>
  plan.rows.filter(
    (row) => row.key !== "made" && row.status !== "written" && row.status !== "no-source",
  );

export type CopyEnding = {
  title: string;
  /** Said first, plainly, when the copy's limits weren't written: it has the defaults. */
  warning: string | null;
  line: string;
  /** Said after the rows; null for none. */
  after: string | null;
  open: boolean;
  check: boolean;
  retry: boolean;
  announce: string;
};

/** How a copy that was made ends: every setting as chosen, or some still to see to. */
export function copyEnding(plan: CopyPlan, sourceName: string): CopyEnding {
  const made = plan.rows.find((row) => row.key === "made");
  const listed = made?.status === "written";
  const left = unsettled(plan);
  const limits = plan.rows.find((row) => row.key === "tools");
  const skills = plan.rows.find((row) => row.key === "skills");
  const warnings = [
    ...(limits && limits.status !== "written"
      ? [
          `${plan.name} has the gateway's default permissions, not ${sourceName}'s, until that row is written.`,
        ]
      : []),
    ...(skills && skills.status !== "written"
      ? [`${plan.name} may use more skills than ${sourceName} until that row is written.`]
      : []),
  ];
  const warning = warnings.length > 0 ? warnings.join(" ") : null;
  if (listed && left.length === 0)
    return {
      title: "New bot with the selected settings",
      warning,
      line: `${plan.name} is listed. The settings you selected were written and read back.`,
      after: `What its tools, skills and models do can still differ from ${sourceName}: the gateway decides, with its own defaults.`,
      open: true,
      check: false,
      retry: false,
      announce: `${plan.name} is ready`,
    };
  const count = left.length === 1 ? "1 setting doesn't" : `${left.length} settings don't`;
  return {
    title: "Some settings still need attention",
    warning,
    line: listed
      ? `${plan.name} is listed. ${count} read back as chosen.`
      : `${plan.name} was made. ${count} read back as chosen.`,
    after: null,
    open: listed,
    check:
      !listed || made?.status === "unchecked" || left.some((row) => row.status === "unchecked"),
    retry: retryable(plan).length > 0,
    announce: "Some settings still need attention",
  };
}

export const refusedLine = (message: string) => ({
  lead: "The gateway didn't make the copy:",
  rest: `“${message}”. Nothing was made.`,
});

/** A create whose answer didn't come: what the bot list read after it says. */
export function unconfirmedLine(name: string, listed: boolean | null, on?: string): string {
  if (listed === null) return `Couldn't check whether ${name} was created.`;
  const who = on === undefined ? "The gateway" : atStart(on);
  return listed
    ? `Couldn't confirm creation. ${who} lists a bot called ${name}. Open it to review it.`
    : `Couldn't confirm creation. ${who} doesn't list a bot called ${name}.`;
}

/** Above a form that stays while the app is on another computer than `on`, the one it is for. */
export const keptForLine = (on: string): string =>
  `Clawtrate is now connected to another computer. What you typed stays here. Go back to ${on} to finish.`;

/** Why Duplicate's dialog no longer applies: another computer, or a new connection. */
export function elsewhereLine(where: "gateway" | "connection"): string {
  return where === "gateway"
    ? "Clawtrate is now connected to another computer, so this no longer applies. Nothing more was sent."
    : "The connection changed since this opened, so it no longer applies. Nothing more was sent.";
}
