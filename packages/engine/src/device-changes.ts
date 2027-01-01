// What a bot changes of the devices paired with this engine (#3873), and its lines. A device and
// sharing are no part of the record, so the server makes the change with the function the person's
// own button calls (`PairedDevices`), and the line then says what was done. The line is the one every
// bot-made change has (`setting-changes.ts`). Only a rename has an Undo: the server puts the old name
// back, and only then `setting.undo` marks the line.
import type { NotPutBack } from "./computer-renames.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey, settingWritten } from "./setting-written.ts";
import type { Decider } from "./types.ts";
import type { SettingChange } from "./wire/frames.ts";

/** A device paired with the engine, as Paired devices in Settings shows it. */
export interface PairedDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  connected: boolean;
  /** Only Settings changes it, never a bot. */
  settingsOnly: boolean;
  /** An iPhone whose app shows widgets: `unmarked` gets none until it is marked as the owner's. */
  widgets?: "shown" | "unmarked";
}

/** The paired devices and sharing, as the engine server has them (`server.ts`). */
export interface PairedDevices {
  list(): PairedDevice[];
  /** No way to mark devices here. With an id, only for a device that could otherwise be marked. */
  noDeviceMark?(id?: string): boolean;
  /** The engine's own computer, as a sentence names it. */
  computer(): string;
  /** The computers that joined to run its bots, by name: turning sharing off ends them too. */
  machines(): string[];
  sharing(): boolean;
  /**
   * What the person types on the engine's computer to turn sharing off, where no app holds the
   * owner's credential it needs; undefined where the app there turns it off.
   */
  readonly sharingOffCommand: string | undefined;
  /** Whether `id` is the last device that could let the app on the device `app` back in. */
  lastWayBack(id: string, app: string | undefined): boolean;
  /** False when it is no longer paired. */
  rename(id: string, name: string): boolean;
  remove(id: string): boolean;
  turnSharingOff(): void;
}

export const DEVICE_NAME = "device-name";
export const DEVICE_REMOVED = "device-removed";
export const SHARING_OFF = "sharing-off";
/** What the line of sharing turned off is of: there is one. */
export const SHARING_OF = "engine";

/** The person's own call for each, whose right a bot's card for it, and an Undo, need. */
export const DEVICE_CALLS: Readonly<Record<string, string>> = {
  [DEVICE_NAME]: "device.rename",
  [DEVICE_REMOVED]: "device.revoke",
  [SHARING_OFF]: "sharing.off",
};

/** The lines, `from` and `to` as the change keeps them. */
const SAID: Readonly<Record<string, (bot: string, from: string, to: string) => string>> = {
  [DEVICE_NAME]: (bot, from, to) => `${bot} renamed ${from} to ${to}.`,
  [DEVICE_REMOVED]: (bot, from) => `${bot} removed ${from} from your paired devices.`,
  [SHARING_OFF]: (bot) => `${bot} turned off sharing. Your other devices are no longer paired.`,
};
const NOT_PAIRED = "That device isn't paired any more, so there's nothing to undo.";

const NAME_PREFIX = settingKey(DEVICE_NAME, "");
/** Whether a line's setting is a paired device's name, which only the server can put back. */
export const isDeviceNameKey = (setting: string): boolean => setting.startsWith(NAME_PREFIX);

/** The sentence of a rename's line once it is undone. */
export const deviceRenameUndone = ({ from, to }: SettingChange): string =>
  `${String(to)} is called ${String(from)} again.`;

export const DEVICE_CHANGE_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, for what the server did for the bot `botId` in its task `taskId`; no client sends
   * it. It is only told: the change was made, so its line comes whatever became of the run.
   */
  "device.changed.bot"(state, command, newId) {
    const { botId, taskId, setting, of, from, to } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const key = settingKey(String(setting), String(of));
    const renamed = setting === DEVICE_NAME;
    const change: SettingChange = {
      ...{ changeId: command.id, setting: key, botId: bot.id, from, to, undone: false },
      // Nothing brings a device back: said to be replaced by itself, so no app offers Undo.
      ...(!renamed && { replacedBy: command.id }),
    };
    return {
      events: [
        ...(renamed ? settingWritten(state, key, command.id) : []),
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: SAID[String(setting)]!(bot.name, String(from), String(to)),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            change,
          },
        },
      ],
      effects: [],
    };
  },
  /** The engine's, once a person renamed the device `deviceId`: a bot's lines of it lose their Undo. */
  "device.renamed": (state, command) => ({
    events: settingWritten(
      state,
      settingKey(DEVICE_NAME, String(command.payload.deviceId)),
      command.id,
    ),
    effects: [],
  }),
};

/** Gives the device of the rename `change` its old name back; or why it keeps the one it has. */
export function putDeviceNameBack(
  devices: PairedDevices,
  { setting, from, to }: SettingChange,
): NotPutBack | undefined {
  const id = setting.slice(NAME_PREFIX.length);
  const device = devices.list().find((each) => each.id === id);
  if (device === undefined) return { reason: NOT_PAIRED };
  if (device.name !== to || !devices.rename(id, String(from)))
    return { reason: SETTING_CHANGE_CHANGED_SINCE };
  return undefined;
}
