// The words of Duplicate <Bot> (docs/design/bots.md section 24, F-048): who may duplicate, the
// checklist and what each item copies, what is never copied, each row's word from what the read
// after its write returned, and how the dialog ends. Every sentence a person reads is here, so
// each is tested by its words.

import {
  parseModelRef,
  retryable,
  type BotCopySource,
  type ConnectionState,
  type CopyItem,
  type CopyPlan,
  type CopyRow,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import { atStart } from "../format.ts";

/** Whether this connection can duplicate: offline and below admin are said, never offered. */
export type CopyOffer = "offline" | "needs-admin" | "ready";

export function copyOffer(
  connection: Pick<ConnectionState, "status" | "canAdmin">,
  info: Pick<HostInfo, "readOnly">,
): CopyOffer {
  if (connection.status !== "connected") return "offline";
  if (info.readOnly || !connection.canAdmin) return "needs-admin";
  return "ready";
}

/** Why Duplicate… isn't offered, behind its "i"; null when it is. */
export function copyUnavailable(name: string, offer: CopyOffer, on?: string): string | null {
  if (offer === "offline")
    return `Not connected to ${on ?? "the gateway"}. Duplicating ${name} needs the connection.`;
  if (offer === "needs-admin") return `Duplicating ${name} needs admin access.`;
  return null;
}

export const NAME_LABEL = "Name of the copy";
export const defaultCopyName = (name: string) => `${name} copy`;
export const COPIED_HEADING = "Copied to it";
export const NOT_COPIED_HEADING = "Not copied";
export const UNLINKED_LINE = (name: string) =>
  `The copy is a new bot with its own workspace folder. Nothing links it to ${name} afterwards: changing one doesn't change the other.`;

/** The account a model names, as the person knows it: its label, or its name after the provider. */
export function accountName(id: string, accounts: GatewayAccount[]): string {
  const found = accounts.find((account) => account.id === id);
  return found?.label ?? id.slice(id.indexOf(":") + 1);
}

/** The source's account when it keeps it alone, so a copy can't use it; null otherwise. */
export function keptAlone(
  source: BotCopySource,
  accounts: GatewayAccount[],
): GatewayAccount | null {
  const account = parseModelRef(source.model)?.account;
  if (!account) return null;
  const found = accounts.find((each) => each.id === account);
  return found && found.keptBy === source.botId ? found : null;
}

/** The shared accounts a copy may use instead, of the model's provider. */
export function sharedAccounts(
  source: BotCopySource,
  accounts: GatewayAccount[],
): GatewayAccount[] {
  const provider = parseModelRef(source.model)?.provider;
  return accounts.filter((each) => each.provider === provider && each.keptBy === null);
}

export type ChecklistItem = {
  item: CopyItem;
  label: string;
  /** One plain line under the box: what it copies, or, unticked, what the copy gets instead. */
  line: string;
  /** A longer explanation, behind its "i"; null for none. */
  more: string | null;
};

/** The checklist: only the items the source has something for. */
export function checklist(
  source: BotCopySource,
  accounts: GatewayAccount[],
  ticked: ReadonlySet<CopyItem>,
): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  if (source.picture || source.label !== null)
    items.push({
      item: "picture",
      label: "Picture and label",
      line: "The picture the gateway has for it, and its label.",
      more: null,
    });
  if (source.model !== null || source.effort !== null) {
    const ref = parseModelRef(source.model);
    const kept = keptAlone(source, accounts);
    const model = ref ? `${ref.provider}/${ref.model}` : null;
    const parts = [
      ...(ref?.account && !kept ? [accountName(ref.account, accounts)] : []),
      model ?? `the gateway's default model, ${source.defaultModel ?? "none"}`,
      ...(source.effort ? [`effort ${source.effort}`] : []),
    ];
    items.push({
      item: "model",
      label: kept ? "Model and effort, on an account you choose" : "Model, account and effort",
      line: !ticked.has("model")
        ? `Without it the copy uses the gateway's default model, ${source.defaultModel ?? "none"}, and its default effort.`
        : kept
          ? `${kept.label ?? accountName(kept.id, accounts)} is kept by ${source.name} alone, so the copy can't use it.`
          : `${parts.join(", ")}.`,
      more: "Written as New bot writes it: the model with its account, then an empty fallback list.",
    });
  }
  items.push({
    item: "instructions",
    label: "Instructions and personality",
    line: "AGENTS.md and SOUL.md, as they are now. A file the source doesn't have leaves the copy's starting file.",
    more: null,
  });
  if (source.tools || source.skills || source.limitsLeftOut.length > 0)
    items.push({
      item: "tools",
      label: "Tool permissions and skills",
      line: ticked.has("tools")
        ? "What it may do with its tools, and which skills it has."
        : `Without it the copy gets the gateway's defaults for a new bot, which may allow more than ${source.name} is allowed.`,
      more: null,
    });
  return items;
}

/** The source's limits that are its own, named under the box as not copied, one line a kind. */
export function limitsLeftOutLines(source: BotCopySource): string[] {
  return source.limitsLeftOut.map((each) =>
    each === "github"
      ? `Not copied: its GitHub sign-in, which is ${source.name}'s own. The copy uses the gateway's defaults for it.`
      : each === "sandbox-setup"
        ? "Not copied: its sandbox's own set-up (image, environment, folders, remote host). The copy uses the gateway's defaults for those."
        : "Not copied: its own paths, machines and senders for commands and messages. The copy uses the gateway's defaults for those.",
  );
}

export const GATEWAY_CHOOSES = "Let the gateway choose";
export const gatewayChoosesLine = (model: string) =>
  `The copy gets ${model} with no account: the gateway picks one of the provider's accounts for each run.`;

/** What a copy never has, listed whatever is ticked. */
export function notCopied(source: BotCopySource, accounts: GatewayAccount[]): string[] {
  const routines =
    source.routines === null
      ? "Its routines. A copy would run them twice."
      : source.routines.length > 0
        ? `Its routines: ${source.routines.join(", ")}${source.routinesOmitted > 0 ? ` and ${source.routinesOmitted} more` : ""}. A copy would run them twice.`
        : null;
  const own = accounts.filter((each) => each.keptBy === source.botId);
  return [
    "Its memory: MEMORY.md, its notes, and About you (USER.md)",
    "Its tasks and their history",
    ...(routines ? [routines] : []),
    "The other files in its workspace folder",
    ...(source.route ? [`Its channel route: messages keep going to ${source.name}`] : []),
    ...(own.length > 0
      ? [
          `Its own sign-ins (${own.map((each) => each.label ?? accountName(each.id, accounts)).join(", ")}), which only ${source.name} can use`,
        ]
      : []),
    "Approvals saved for its commands, and rules kept by Clawtrate's rules plugin",
  ];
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
      return "Effort";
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
/** Whether a row's values may be shown in "Review change": never the limits' or the skills'. */
export const reviewable = (row: Pick<CopyRow, "key" | "status">): boolean =>
  row.status === "changed" && row.key !== "made" && row.key !== "tools" && row.key !== "skills";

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

/**
 * The source the form shows again after the accounts changed at the press: the fresh read, or the
 * dialog's own when the fresh read failed or came from another gateway or connection. There is
 * always one, so the dialog never stays at "Duplicating…" with Close disabled.
 */
export function sourceAfterAccountChange(
  source: BotCopySource,
  fresh: BotCopySource | null,
  fromElsewhere: boolean,
): BotCopySource {
  return fresh !== null && !fromElsewhere ? fresh : source;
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

/** Why Duplicate's dialog no longer applies: another computer or gateway, or a new connection. */
export function elsewhereLine(where: "gateway" | "connection", engine: boolean): string {
  if (engine)
    return where === "gateway"
      ? "Clawtrate is now connected to another machine, so this no longer applies. Nothing more was sent."
      : "The connection changed since this opened, so it no longer applies. Nothing more was sent.";
  return where === "gateway"
    ? "Clawtrate is now connected to another gateway, so this dialog no longer applies. Nothing more was sent."
    : "The connection to the gateway changed since this dialog opened, so it no longer applies. Nothing more was sent.";
}
