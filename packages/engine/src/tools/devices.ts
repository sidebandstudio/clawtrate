// The Clawtrate tools for the phones and computers paired with the engine (#3873), as Paired devices
// and Sharing in Settings have them (`device-changes.ts`). Only the owner's own words in a running
// turn let a call ask at all, as for the person's computers. A rename goes at once, with an Undo.
// Removing a device and turning sharing off can't be undone, so each always asks the owner on a card,
// in the words its button's own confirmation has.
import { z } from "zod";
import { NAMES_SHOWN } from "../bots/access-settings.ts";
import { sameName } from "../bots/record.ts";
import {
  DEVICE_CALLS,
  DEVICE_NAME,
  DEVICE_REMOVED,
  type PairedDevice,
  type PairedDevices,
  SHARING_OF,
  SHARING_OFF,
} from "../device-changes.ts";
import { PAIRED_LINES } from "../devices/paired-words.ts";
import { settingRefusal } from "../setting-refusal.ts";
import { settingKey } from "../setting-written.ts";
import { wordsMayManage } from "../turns/speaker.ts";
import { DEVICE_NAME_MAX_CHARS, isDeviceName } from "../wire/frames.ts";
import { callScope } from "../wire/scopes.ts";
import { CHANGED } from "./asking.ts";
import { ask, heldToRun, runAsks } from "./change-setting.ts";
import { computersRefusal } from "./computers.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

const UNCHANGED = "Nothing was changed.";

export const DEVICE_WORDS = {
  notHere: `Paired devices can't be reached from here now. ${UNCHANGED}`,
  none: (name: string, all: string) =>
    `No paired device is called ${name}. ${UNCHANGED}${all === "" ? "" : ` They are: ${all}.`}`,
  several: (name: string, all: string) =>
    `More than one paired device is called ${name}. ${UNCHANGED} Ask the person which one, then ` +
    `call this again with when it joined: ${all}.`,
  settingsOnly: (name: string) =>
    `Only the person can change ${name}, in Settings › Computers. ${UNCHANGED}`,
  sharingSettingsOnly: (computer: string) =>
    `Only the person can turn off sharing now, in Clawtrate on ${computer}, under Settings › Computers. ${UNCHANGED}`,
  /** Where no app may turn sharing off, as for bots that run in the background. */
  sharingByDevice: (computer: string) =>
    `Clawtrate runs in the background on ${computer}, and the app can't turn sharing off there. ` +
    `${UNCHANGED} You can remove each paired phone and app instead. Each then needs a new setup ` +
    "code to come back.",
  moreInSettings: "Settings › Computers has others, which only the person can change there.",
  invite:
    "Nobody is invited yet. Say in one sentence that they choose there who it is and what that " +
    "person may do. Add no steps and no warnings.",
  noInvite:
    "Only an Owner or a Manager can invite someone here. Nothing was opened. Tell the person to ask one of them.",
  noPeople:
    "This version of Clawtrate can't add another person yet. Nothing was opened. Say only that, in " +
    "one sentence, and never offer a code for a phone instead: whoever joins with one is there as " +
    "the person themselves.",
  badName: `That name can't be used. Use one line of up to ${DEVICE_NAME_MAX_CHARS} characters. ${UNCHANGED}`,
  sameName: (name: string) => `It is called ${name} already. ${UNCHANGED}`,
  gone: (name: string) => `${name} isn't paired any more. ${UNCHANGED}`,
  offAlready: `Sharing is off already. ${UNCHANGED}`,
  sharing: (on: boolean) => `Sharing is ${on ? "on" : "off"}.`,
  /** Who can read a chat here, as far as Clawtrate knows. `others` are the team's, without the owner. */
  seenBy: (computer: string, paired: boolean, others: readonly string[]) =>
    others.length > 0
      ? `In Clawtrate, everyone in the team can read this chat: the owner, ${others.join(", ")}.`
      : `In Clawtrate, this chat can be read only on ${computer}` +
        (paired ? " and the devices paired with it." : "."),
  renameCard: (which: string, to: string) => `Rename ${which} to ${to}?`,
  writingFrom: (name: string) => `You're writing from ${name}.`,
  noDevices: "No phone or other app is paired now.",
  devices: (names: string) => `Paired now: ${names}.`,
  machines: (names: string, one: boolean, computer: string) =>
    `${names} no longer ${one ? "runs" : "run"} bots for ${computer}.`,
} as const;

/**
 * "Dec 3, 5:40 PM", with an ordinary space in it, as a bot gives it back. It is the engine's time,
 * and the person's own screen may be in another zone, so one that tells two devices apart is `zoned`.
 */
const time = (at: number, { seconds = false, zoned = false } = {}): string =>
  new Date(at)
    .toLocaleString("en-US", {
      ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
      ...(seconds && { second: "2-digit" }),
      ...(zoned && { timeZoneName: "short" }),
    })
    .replace(/\s+/gu, " ");

/**
 * When each device joined, by its id, as Paired devices says it: to the minute, for devices of one
 * name to the second where the minute is the same, and with the end of its id where that is too.
 * Only for those of one name does it name the time zone.
 */
export function joinedTimes(devices: readonly PairedDevice[]): Map<string, string> {
  const alike = (device: PairedDevice) =>
    devices.filter((each) => each.id !== device.id && sameName(each.name, device.name));
  const joined = (device: PairedDevice): string => {
    const others = alike(device);
    if (others.length === 0) return time(device.createdAt);
    const alone = (how: { seconds?: boolean }) =>
      others.every((each) => time(each.createdAt, how) !== time(device.createdAt, how));
    if (alone({})) return time(device.createdAt, { zoned: true });
    const second = time(device.createdAt, { seconds: true, zoned: true });
    return alone({ seconds: true }) ? second : `${second} · ID ending ${device.id.slice(-4)}`;
  };
  return new Map(devices.map((device) => [device.id, joined(device)]));
}

const named = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const shortened = (names: readonly string[]): string =>
  named(names.length > NAMES_SHOWN ? [...names.slice(0, 2), `${names.length - 2} more`] : names);

/** The devices and the ids of the turn's words, newest first, when they may ask now; else refuses. */
function held(context: ToolContext): { devices: PairedDevices; words: readonly string[] } {
  heldToRun(context);
  const may = computersRefusal(context);
  if ("refused" in may) return refuse(may.refused);
  const { devices } = context;
  return devices === undefined ? refuse(DEVICE_WORDS.notHere) : { devices, words: may.words };
}

/** A device as the person tells it from the others: its name, with when it joined for two of a name. */
function whichOf(devices: readonly PairedDevice[], device: PairedDevice): string {
  const alone = devices.every((each) => each.id === device.id || !sameName(each.name, device.name));
  return alone ? device.name : `${device.name}, joined ${joinedTimes(devices).get(device.id)}`;
}

/** The one device a call names; else a refusal that says which there are. */
function theDevice(devices: PairedDevices, name: string, joined: string | undefined): PairedDevice {
  const all = devices.list();
  if (all.length === 0) return refuse(PAIRED_LINES.empty(devices.computer()));
  const times = joinedTimes(all);
  const called = all.filter((each) => sameName(each.name, name.trim()));
  const open = called.filter((each) => !each.settingsOnly);
  const given = joined
    ?.replace(/\s+/gu, " ")
    .replace(/^joined /iu, "")
    .trim();
  const [device, other] =
    given === undefined ? open : open.filter((each) => sameName(times.get(each.id)!, given));
  if (device !== undefined && other === undefined) return device;
  if (open.length > 0) {
    const which = open.map(
      ({ id, connected, lastSeenAt }) =>
        `${times.get(id)} (${connected ? "connected" : `last seen ${time(lastSeenAt)}`})`,
    );
    return refuse(DEVICE_WORDS.several(open[0]!.name, which.join("; ")));
  }
  if (called.length > 0)
    return refuse(
      settingRefusal(DEVICE_WORDS.settingsOnly(called[0]!.name), { place: "paired-devices" }),
    );
  const names = all.filter((each) => !each.settingsOnly).map((each) => each.name);
  return refuse(DEVICE_WORDS.none(name.trim(), names.join(", ")));
}

/** Writes the line of what was done, and gives its sentence. */
function said(context: ToolContext, setting: string, of: string, from: string, to: string): string {
  const { botId, taskId } = context;
  const { events } = context.commit("device.changed.bot", {
    ...{ botId, taskId, setting, of, from, to },
  });
  return String(events.find((event) => event.kind === "message.sent")?.payload.text);
}

const DEVICE = z.string().describe("The device's name, as list_devices gives it.");
const JOINED = z
  .string()
  .optional()
  .describe("Only when several devices have that name: when it joined, as list_devices says it.");

export const listDevices = defineTool({
  name: "list_devices",
  description:
    "Lists the phones and computers paired with the computer you run on, as Paired devices in " +
    "Settings › Computers does: each one's name, whether it is connected or when it was last seen, " +
    "when it joined, whether the person is writing from it, and whether sharing is on. Call it only " +
    "when the person asks about their devices, or who can see this chat: then its last line is the whole " +
    "answer, in a sentence or two, with no look at folders or accounts. It changes nothing. list_computers is another " +
    "list: the computers that have bots of their own. Only the person connects a new phone or computer, " +
    "on that computer's page in Settings › Computers under Connect a phone or computer: Make a code, On the same Wi-Fi, " +
    "Turn on or Have a secure address?",
  input: {},
  async run(_input, context) {
    const { devices, words } = held(context);
    const all = devices.list();
    const from = context.computers?.cameFrom(words);
    const times = joinedTimes(all);
    const open = all.filter((each) => !each.settingsOnly);
    const lines = open.map(({ id, name, connected, lastSeenAt }) =>
      [
        `- ${name}: ${connected ? "connected" : `last seen ${time(lastSeenAt)}`}`,
        `joined ${times.get(id)}`,
        ...(id === from ? ["the person is writing from it"] : []),
      ].join(", "),
    );
    return [
      ...(all.length === 0 ? [PAIRED_LINES.empty(devices.computer())] : lines),
      ...(open.length < all.length ? [DEVICE_WORDS.moreInSettings] : []),
      DEVICE_WORDS.sharing(devices.sharing()),
      DEVICE_WORDS.seenBy(
        devices.computer(),
        all.length > 0,
        context.record.view((state) => state.people().map(({ name }) => name)),
      ),
    ].join("\n");
  },
});

export const renameDevice = defineTool({
  name: "rename_device",
  description:
    "Gives a paired phone or computer another name, as Rename under Paired devices in Settings › " +
    "Computers does; nothing on the device changes. Use it when the person asks. The task shows a " +
    "line saying so, and the person can undo it. When several devices have the name, it changes " +
    "nothing and says what tells them apart, for you to ask which one. Returns what it is called " +
    "now, read back after the change, or why nothing was changed.",
  input: {
    device: DEVICE,
    name: z.string().describe("Its new name, on one line."),
    joined: JOINED,
  },
  ownCard: true,
  async run({ device, name, joined }, context) {
    const { devices } = held(context);
    const to = name.trim();
    if (!isDeviceName(to)) return refuse(DEVICE_WORDS.badName);
    const target = theDevice(devices, device, joined);
    if (target.name === to) return DEVICE_WORDS.sameName(to);
    if (runAsks(context, callScope(DEVICE_CALLS[DEVICE_NAME]!))) {
      const card = DEVICE_WORDS.renameCard(whichOf(devices.list(), target), to);
      await ask(context, settingKey(DEVICE_NAME, target.id), { card }, { byOwner: true });
      held(context);
      const now = devices.list().find((each) => each.id === target.id);
      if (now === undefined) return refuse(DEVICE_WORDS.gone(target.name));
      if (now.name !== target.name) return refuse(CHANGED);
    }
    if (!devices.rename(target.id, to)) return refuse(DEVICE_WORDS.gone(target.name));
    const line = said(context, DEVICE_NAME, target.id, target.name, to);
    return `${line} The task shows a line saying so, and the person can undo it.`;
  },
});

/** The card for removing the device `id`, as things are now; undefined once it isn't paired. */
function removeCard(devices: PairedDevices, id: string, app: string | undefined) {
  const all = devices.list();
  const device = all.find((each) => each.id === id);
  if (device === undefined) return undefined;
  const computer = devices.computer();
  const allows = [
    PAIRED_LINES.removeLine(whichOf(all, device), device.name, computer),
    ...(id === app ? [DEVICE_WORDS.writingFrom(whichOf(all, device))] : []),
    ...(devices.lastWayBack(id, app) ? [PAIRED_LINES.removeLastOther(computer)] : []),
  ];
  return `${PAIRED_LINES.removeTitle(device.name)}\n${allows.join(" ")}`;
}

export const removeDevice = defineTool({
  name: "remove_device",
  description:
    "Removes a paired phone or computer, as Remove under Paired devices in Settings › Computers " +
    "does: it no longer opens the bots here until it is paired again with a new code. Use it only " +
    "when the person asks. It can't be undone, so it always asks the person on a card, also for the " +
    "device they are writing from. When several devices have the name, it changes nothing and says " +
    "what tells them apart, for you to ask which one. Returns what was done, read back after it, or " +
    "why nothing was changed.",
  input: { device: DEVICE, joined: JOINED },
  ownCard: true,
  async run({ device, joined }, context) {
    const { devices, words } = held(context);
    const { id, name } = theDevice(devices, device, joined);
    const app = context.computers?.cameFrom(words);
    const card = removeCard(devices, id, app)!;
    await ask(context, settingKey(DEVICE_REMOVED, id), { card }, { byOwner: true });
    held(context);
    const now = removeCard(devices, id, app);
    if (now === undefined) return refuse(DEVICE_WORDS.gone(name));
    if (now !== card) return refuse(CHANGED);
    if (!devices.remove(id)) return refuse(DEVICE_WORDS.gone(name));
    return `${said(context, DEVICE_REMOVED, id, name, "gone")} The task shows a line saying so.`;
  },
});

/** The card for turning sharing off, as things are now, and the ids of the devices it is about. */
function sharingCard(devices: PairedDevices, app: string | undefined) {
  const all = devices.list();
  const names = all.map((each) => whichOf(all, each));
  const machines = devices.machines();
  const computer = devices.computer();
  const writing = all.find((each) => each.id === app);
  const allows = [
    PAIRED_LINES.sharingOffLine(computer),
    names.length === 0 ? DEVICE_WORDS.noDevices : DEVICE_WORDS.devices(shortened(names)),
    ...(writing === undefined ? [] : [DEVICE_WORDS.writingFrom(whichOf(all, writing))]),
    ...(machines.length === 0
      ? []
      : [DEVICE_WORDS.machines(shortened(machines), machines.length === 1, computer)]),
  ];
  const cut = Math.max(names.length, machines.length) > NAMES_SHOWN;
  return {
    card: `${PAIRED_LINES.sharingOffTitle}\n${allows.join(" ")}`,
    // Each by name where the sentence only counts it.
    ...(cut && { whole: [...names, ...machines].join("\n") }),
    ids: all.map((each) => each.id).join(),
    settingsOnly: all.some((each) => each.settingsOnly),
  };
}

export const turnSharingOff = defineTool({
  name: "turn_sharing_off",
  description:
    "Turns off sharing on the computer you run on, as Turn off sharing in Settings › Computers " +
    "does: every paired phone and computer is removed, and each needs a new setup code afterwards. " +
    "Use it only when the person asks for that; to remove one device, use remove_device. It can't " +
    "be undone, so it always asks the person on a card, which they allow in Clawtrate on that " +
    "computer. Where no app there may allow it, as where Clawtrate runs in the background, it asks " +
    "nothing and changes nothing: offer to remove each device with remove_device. Returns what was " +
    "done, read back after it, or why nothing was changed.",
  input: {},
  ownCard: true,
  async run(_input, context) {
    const { devices, words } = held(context);
    if (!devices.sharing()) return DEVICE_WORDS.offAlready;
    if (!devices.sharingOffByApp)
      return refuse(
        settingRefusal(DEVICE_WORDS.sharingByDevice(devices.computer()), {
          place: "paired-devices",
        }),
      );
    const app = context.computers?.cameFrom(words);
    const before = sharingCard(devices, app);
    if (before.settingsOnly)
      return refuse(
        settingRefusal(DEVICE_WORDS.sharingSettingsOnly(devices.computer()), {
          place: "current-computer",
        }),
      );
    // Its own button is the owner's app's alone, on the engine's computer, where one holds the engine.
    await ask(context, settingKey(SHARING_OFF, SHARING_OF), before, { ownerOnly: true });
    held(context);
    if (!devices.sharing()) return DEVICE_WORDS.offAlready;
    const now = sharingCard(devices, app);
    if (now.card !== before.card || now.whole !== before.whole || now.ids !== before.ids)
      return refuse(CHANGED);
    devices.turnSharingOff();
    const line = said(context, SHARING_OFF, SHARING_OF, "on", "off");
    return `${line} ${DEVICE_WORDS.sharing(devices.sharing())} The task shows a line saying so.`;
  },
});

export const inviteSomeone = defineTool({
  name: "invite_someone",
  description:
    "Shows the person the button that opens Invite, where another person gets to use the bots here. " +
    'Call it at once, and nothing before it, for "let my wife use you", "share you with Sam" or ' +
    '"add someone to the team". It invites nobody: the person names them there, chooses what they ' +
    "may do and gives them the code. Never make, show or ask for a code in the chat. It isn't for a " +
    "phone or computer of the person's own. Returns what to say.",
  input: {},
  run(_input, context) {
    heldToRun(context);
    if (!context.people) return DEVICE_WORDS.noPeople;
    const { record, turnId } = context;
    if (!record.view((state) => wordsMayManage(state, turnId)))
      return refuse(DEVICE_WORDS.noInvite);
    return { text: DEVICE_WORDS.invite, setting: { place: "invite" } };
  },
});

/** The tools for the devices paired with the engine. */
export const DEVICE_TOOLS = [listDevices, renameDevice, removeDevice, turnSharingOff] as const;
