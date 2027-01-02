// Files chosen with "+" and not sent yet (F-284, F-285), kept per draft under the same key as
// its words (`drafts.ts`: the gateway by its identity, and the task), so they follow the draft
// and are never shown, or sent, on another gateway or task. Where the drafts outlast the app
// (`keeping`), a file stays as long as it stands in the box, and until the engine has a message
// sent with it: its copy moves to the session's own folder (`Pickers.keep`) and the draft keeps
// it by name (`Drafts.setFiles`), so after iOS ends the app it is back in its box with the words;
// copies no draft names any more are deleted then (`Pickers.kept`). A file kept 30 days goes at
// the next launch, as does one whose copy is gone: its chip stays, saying to add it again, until
// it is removed, and the message is sent without it. A copy that can't be moved, as on a full
// phone, serves this launch only, and its chip says so at once. The files of a waiting message
// taken back stay on the engine, which keeps them for the draft: the draft names each by the
// engine's id, and the next message sends it under that id (`putBack`). A draft's
// words typed for a secret, and so its files, are kept only while the app runs (`drafts.ts`).
// Elsewhere, files live while the app runs, their copies in the cache, which the next launch
// sweeps (`Pickers.sweep`).
// A file is read only as its message is sent: into core's store (`AttachmentStore`), whose room
// core checks before the bytes are read, and from there, as the message takes it, into core's
// outbox. So no file's content waits in memory with a draft, and the store's time limit never
// runs out under one. A copy whose content isn't the size it was chosen at, or that is gone, goes
// back marked unreadable. Forget ends what was under way, and every copy kept for the session: a
// pick or a send that lands after it keeps nothing, and deletes its copies.
// A deleted task's draft goes the same way on its own (`drop`): its files and their copies, and
// a pick or send for that draft that lands after it; every other draft's are as they were. Files
// a held message holds are written to new copies before it is given back to be edited (`copy`),
// all of them or none, so a draft still holds no file's content and a failed write loses none.

import {
  NAME_NOT_SENT,
  refusedFiles,
  validateAttachmentMeta,
  type AttachmentInfo,
  type AttachmentStore,
  type OutgoingAttachment,
} from "@clawtrate/core";
import type { PickedFile, Pickers } from "./host/pickers.ts";
import { ATTACH_WORDS } from "./presentation/attachments.ts";

import { gatewayOf, type Drafts, type KeptFile } from "./drafts.ts";

/** One chosen file in the composer. */
export type Chip = {
  key: string;
  name: string;
  mimeType: string;
  bytes: number;
  /** The app's copy. */
  uri: string;
  /** Why it can't go, apart from the gateway's limits, which are checked as it is drawn. */
  error: string | null;
  /** When it was kept with its draft across launches (`keeping`). */
  keptAt?: number;
  /** Nothing is left of it to send: it goes without it. */
  gone?: NonNullable<KeptFile["gone"]>;
  /**
   * Its copy couldn't be kept: it is lost if the app closes. The device, when that was because it
   * is full.
   */
  unkept?: Device | true;
  /** On the engine already, under this id: a waiting message's file taken back. No copy is here. */
  engine?: AttachmentInfo;
};

export type Attached = {
  /** A draft's files, in the order chosen; the same list until it changes. */
  get(draft: string): readonly Chip[];
  /**
   * Which Forget or drop this is: a pick opened before the next Forget, or before the next drop of
   * its own draft, keeps nothing.
   */
  generation(): number;
  /**
   * Add files to a draft, after any it has, at most `most` in all. Those past it, and every one
   * if Forget came after `generation`, aren't kept and their copies are deleted. Gives how many
   * past `most` weren't kept.
   */
  add(
    draft: string,
    files: readonly PickedFile[],
    since?: { generation: number; most: number },
  ): number;
  /**
   * Run a pick for a draft. `picking` is true until it ends, also once the chat was left: a picker
   * closes before iOS has handed over its photos, which takes a while for many of them or for one
   * still in iCloud. `at` gives the draft they are for now: a new task's moves when its bot changes.
   */
  pick<T>(draft: string, run: (at: () => string) => Promise<T>): Promise<T>;
  picking(draft: string): boolean;
  /** Take one away; the app's copy goes with it. */
  remove(draft: string, key: string): void;
  /**
   * Send a draft's files with its message. They leave the draft at once; each is read into
   * core's store, and `deliver` sends the message with their ids, and the engine's own files among
   * them (`Chip.engine`). Sent, the copies are deleted;
   * refused, the store lets them go and they come back to the draft, ahead of any chosen since,
   * one that couldn't be read marked so, and the refusal is thrown on. Forgotten meanwhile,
   * nothing comes back, the copies are deleted, and `Forgotten` is thrown.
   */
  send<T>(
    draft: string,
    deliver: (ids: string[], engineFiles: AttachmentInfo[]) => Promise<T>,
  ): Promise<T>;
  /** Resolves once each send under way has read its files and gone on to `deliver`, or ended. */
  handedOver(): Promise<unknown>;
  /** A waiting message's files the engine keeps, taken back: ahead of any the draft has. */
  putBack(draft: string, files: readonly AttachmentInfo[]): void;
  /**
   * The files a held message holds, each written to a new copy of the app's own before the message
   * is taken back to be edited: all of them, or, one failing, none, the copies deleted and the
   * error thrown, so the message keeps its files.
   */
  copy(files: readonly OutgoingAttachment[]): Promise<Copies>;
  /** Forget every draft's files: the gateway is forgotten. */
  forget(): void;
  forgetGateway(gatewayId: string): void;
  /** A deleted task's files where its draft was: as Forget, for that draft alone. */
  drop(draft: string): void;
  /** Called after each change to what `get` or `picking` gives. */
  subscribe(listener: () => void): () => void;
};

export type Device = "iPhone" | "iPad";

const NONE: readonly Chip[] = Object.freeze([]);
/** How long a file is kept with its draft. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** Deleted tasks' drafts remembered at most, for a pick or send still under way. */
const MAX_DROPPED = 50;

/** A copy `Pickers.keep` couldn't move because the device is out of space. */
export class DeviceFull extends Error {
  constructor() {
    super("The device is out of space.");
  }
}

/** A send that Forget overtook: nothing of it comes back. */
export class Forgotten extends Error {
  constructor() {
    super("Forgotten with its gateway.");
  }
}

/** The bytes a base64 text decodes to, as core counts them. */
const bytesOf = (base64: string) =>
  Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** A file whose copy couldn't be read as its message was sent. */
class Unread extends Error {
  readonly chip: string;
  constructor(chip: Chip) {
    super(`${chip.name}: ${ATTACH_WORDS.unread}`);
    this.chip = chip.key;
  }
}

/** A held message's files, copied to be edited (`Attached.copy`). */
export type Copies = {
  /**
   * The message was taken back: its files join a draft, after any it has, and core's store lets go
   * of the ones the take back held (`held`). A Forget, or a drop of that draft, since the copies
   * began keeps none.
   */
  keep(draft: string, held: readonly AttachmentInfo[]): void;
  /** The message stays: the copies are deleted. */
  discard(): void;
};

/** The bytes a base64 text holds. */
const sizeOf = (content: string) =>
  (content.length / 4) * 3 - (content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0);

export function createAttached(
  store: AttachmentStore,
  /** Without `write`, a file given back to be edited comes back marked unreadable. */
  pickers: Pick<Pickers, "read" | "remove"> & Partial<Pick<Pickers, "write" | "keep">>,
  /**
   * Files kept with `drafts` across launches, their copies in the session's own `folder` on this
   * `device`.
   */
  options?:
    | { drafts: Pick<Drafts, "bindFiles" | "setNotice"> }
    | {
        drafts: Pick<
          Drafts,
          "files" | "setFiles" | "subscribe" | "bindFiles" | "whenStored" | "setNotice"
        >;
        pickers: Pick<Pickers, "keep" | "kept">;
        folder: string;
        device: Device;
      },
): Attached {
  const keeping = options && "folder" in options ? options : undefined;
  const drafts = new Map<string, readonly Chip[]>();
  /** Each send's files, by draft, until the engine has them or they are back in the box. */
  const going = new Set<{ draft: string; chips: readonly Chip[]; read: Promise<void> }>();
  /** The draft of each pick under way. */
  const picks: { draft: string }[] = [];
  // Nothing is saved until the kept drafts are read, and what they kept is back (`restore`).
  let restored = false;
  const listeners = new Set<() => void>();
  let next = 0;
  // Chips put back go ahead of every other (`order`), an older message's ahead of a newer one's.
  let ahead = 0;
  let generation = 0;
  /** The generation of the last Forget, and of each draft's last drop, the oldest giving way. */
  let forgotAt = 0;
  const droppedAt = new Map<string, number>();
  const erasedAt = new Map<string, number>();
  /** Forget, or a drop of `draft`, came after `since`: what was under way keeps nothing. */
  const ended = (draft: string, since: number) =>
    since < forgotAt ||
    (droppedAt.get(draft) ?? -1) > since ||
    (erasedAt.get(gatewayOf(draft)) ?? -1) > since;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const order = (chip: Chip) => Number(chip.key.slice("file-".length));
  const copyOf = (chip: Chip) => chip.uri.slice(chip.uri.lastIndexOf("/") + 1);
  const save = (draft: string, keep = keeping?.drafts.setFiles) => {
    if (!keep || !restored) return;
    const sending = [...going].flatMap((each) => (each.draft === draft ? each.chips : []));
    keep(
      draft,
      [...sending, ...get(draft)]
        .sort((a, b) => order(a) - order(b))
        .flatMap(({ keptAt, ...chip }) =>
          keptAt === undefined
            ? []
            : [
                {
                  copy: chip.engine?.id ?? copyOf(chip),
                  name: chip.name,
                  mimeType: chip.mimeType,
                  bytes: chip.bytes,
                  at: keptAt,
                  ...(chip.engine && { engine: true as const }),
                  ...(chip.gone && { gone: chip.gone }),
                },
              ],
        ),
    );
  };
  const put = (draft: string, chips: readonly Chip[]) => {
    if (chips.length === 0) drafts.delete(draft);
    else drafts.set(draft, chips);
    save(draft);
    notify();
  };
  const get = (draft: string) => drafts.get(draft) ?? NONE;
  const chipOf = (file: PickedFile & Pick<Chip, "keptAt" | "unkept">): Chip => {
    let error: string | null = null;
    try {
      validateAttachmentMeta(file.name, file.mimeType);
    } catch (cause) {
      error =
        cause instanceof Error && cause.message === NAME_NOT_SENT
          ? NAME_NOT_SENT
          : ATTACH_WORDS.cannotName;
    }
    next += 1;
    return { key: `file-${next}`, ...file, error };
  };
  const engineChip = (info: AttachmentInfo, key: string): Chip => ({
    key,
    name: info.fileName,
    mimeType: info.mimeType,
    bytes: info.sizeBytes,
    uri: "",
    error: null,
    engine: info,
    ...(keeping && { keptAt: Date.now() }),
  });
  /** A copy to keep with its draft, moved to the session's folder. */
  const own = (file: PickedFile): PickedFile & Pick<Chip, "keptAt" | "unkept"> => {
    try {
      if (!keeping)
        return file.opened && pickers.keep ? { ...file, uri: pickers.keep(file.uri, null) } : file;
      const uri = keeping.pickers.keep(file.uri, keeping.folder);
      if (file.opened) keeping.drafts.whenStored(file.opened, () => pickers.remove(file.uri));
      return { ...file, uri, keptAt: Date.now() };
    } catch (error) {
      return { ...file, unkept: error instanceof DeviceFull && keeping ? keeping.device : true };
    }
  };

  const picking = (draft: string) => picks.some((pick) => pick.draft === draft);

  options?.drafts.bindFiles({
    boxes: drafts,
    picking,
    get restored() {
      return restored;
    },
    move(from, to, keep) {
      for (const pick of picks) if (pick.draft === from) pick.draft = to;
      const moving = get(from);
      if (!moving.length) return notify();
      drafts.delete(from);
      drafts.set(
        to,
        [...get(to), ...moving].sort((a, b) => order(a) - order(b)),
      );
      save(from, keep);
      save(to, keep);
      notify();
    },
  });

  if (keeping) {
    const restore = () => {
      const kept = keeping.drafts.files();
      if (restored || kept === null) return;
      restored = true;
      stop();
      const chosen = [...drafts.values(), ...[...going].map((each) => each.chips)]
        .flat()
        .filter((chip) => !chip.engine);
      // shortcut: 30 days are counted at launch only; an app never closed that long keeps its
      // files longer. Count them on coming back to the front too if that matters.
      const ends = Date.now() - KEPT_MS;
      const back = [...kept].flatMap(([draft, files]) =>
        files.map((file) => ({ draft, file, ended: file.gone || file.at < ends })),
      );
      const live = back.filter((each) => !each.ended && !each.file.engine);
      const uris = keeping.pickers.kept(keeping.folder, [
        ...live.map(({ file }) => file.copy),
        ...chosen.map(copyOf),
      ]);
      const changed = new Set([
        ...kept.keys(),
        ...drafts.keys(),
        ...[...going].map((e) => e.draft),
      ]);
      // After any chosen before the kept drafts were read.
      for (const each of back) {
        const { name, mimeType, bytes, at: keptAt, copy, engine } = each.file;
        if (engine) {
          const chip: Chip = {
            ...chipOf({ uri: "", name, mimeType, bytes, keptAt }),
            engine: { id: copy, fileName: name, mimeType, sizeBytes: bytes },
            ...(each.ended && { gone: each.ended }),
          };
          drafts.set(each.draft, [...get(each.draft), chip]);
          continue;
        }
        const uri = each.ended ? null : uris[live.indexOf(each)]!;
        // Its copy gone, its chip only says so, under the copy's name it was kept by.
        const chip = chipOf({ uri: uri ?? copy, name, mimeType, bytes, keptAt });
        drafts.set(each.draft, [...get(each.draft), uri === null ? { ...chip, gone: true } : chip]);
      }
      for (const draft of changed) save(draft);
      notify();
    };
    const stop = keeping.drafts.subscribe(restore);
    restore();
  }

  return {
    get,
    generation: () => generation,
    add: (draft, files, since) => {
      const live = !since || !ended(draft, since.generation);
      const room = live
        ? Math.max(0, (since?.most ?? Infinity) - get(draft).filter((chip) => !chip.gone).length)
        : 0;
      // A restart can follow the draft write but precede removal from the scene's queue.
      const fresh = files.filter((file) => {
        if (!file.opened || !get(draft).some((chip) => copyOf(chip) === file.opened)) return true;
        pickers.remove(file.uri);
        return false;
      });
      const kept = fresh.slice(0, room);
      for (const file of fresh.slice(kept.length)) pickers.remove(file.uri);
      if (kept.length === 0) return live ? fresh.length : 0;
      put(draft, [...get(draft), ...kept.map((file) => chipOf(own(file)))]);
      options?.drafts.setNotice(draft, null);
      return fresh.length - kept.length;
    },
    pick: async (draft, run) => {
      const pick = { draft };
      picks.push(pick);
      notify();
      try {
        return await run(() => pick.draft);
      } finally {
        picks.splice(picks.indexOf(pick), 1);
        notify();
      }
    },
    picking,
    remove: (draft, key) => {
      const chips = get(draft);
      const gone = chips.find((each) => each.key === key);
      if (!gone) return;
      pickers.remove(gone.uri);
      put(
        draft,
        chips.filter((each) => each !== gone),
      );
      options?.drafts.setNotice(draft, null);
    },
    send: async (draft, deliver) => {
      const at = generation;
      const taken = get(draft);
      let handOver = () => {};
      const read = new Promise<void>((resolve) => (handOver = resolve));
      const sending = { draft, chips: taken, read };
      going.add(sending);
      if (taken.length > 0) put(draft, NONE);
      const local = new Map<Chip, string>();
      // In the order chosen: core's store's ids, and the engine's own.
      const sent: string[] = [];
      try {
        for (const chip of taken) {
          if (chip.gone) continue;
          if (chip.engine) {
            sent.push(chip.engine.id);
            continue;
          }
          // Room in core's store, by core's own checks, before anything is read.
          const room = store.reserve({ fileName: chip.name, mimeType: chip.mimeType }, chip.bytes);
          let content: string | null;
          try {
            content = await pickers.read(chip.uri);
          } catch {
            content = null;
          }
          // Missing, or changed since it was chosen: not what the person picked.
          if (content === null || bytesOf(content) !== chip.bytes) {
            room.release();
            throw new Unread(chip);
          }
          const read = content;
          const id = room.commit(() => read).id;
          local.set(chip, id);
          sent.push(id);
        }
        if (ended(draft, at)) throw new Forgotten();
        const onEngine = taken.flatMap((chip) => (chip.engine && !chip.gone ? [chip.engine] : []));
        const delivered = deliver(sent, onEngine);
        handOver();
        const result = await delivered;
        for (const chip of taken) pickers.remove(chip.uri);
        going.delete(sending);
        if (taken.length > 0) save(draft);
        return result;
      } catch (error) {
        handOver();
        going.delete(sending);
        // The message took nothing: what the store holds for it is let go.
        store.release([...local.values()]);
        if (ended(draft, at)) {
          for (const chip of taken) pickers.remove(chip.uri);
          if (taken.length > 0) save(draft);
          throw new Forgotten();
        }
        if (taken.length > 0) {
          const became = refusedFiles(error);
          const back = taken.map((chip): Chip => {
            if (error instanceof Unread && error.chip === chip.key)
              return { ...chip, error: ATTACH_WORDS.unread };
            const engine = chip.engine;
            if (engine) {
              const missing = became?.missing.find((each) => each.id === engine.id);
              return missing ? { ...chip, gone: missing.why === "sent" ? "sent" : true } : chip;
            }
            const id = local.get(chip);
            const kept = became?.kept.find((each) => each.id === id);
            // If saving the new id fails, the stored draft still needs this copy. Let launch sweep it.
            return kept ? engineChip(kept.file, chip.key) : chip;
          });
          // Each comes back to its place in the order the files were chosen (`next`).
          put(
            draft,
            [...back, ...get(draft)].sort((a, b) => order(a) - order(b)),
          );
        }
        throw error;
      }
    },
    handedOver: () => Promise.all([...going].map((each) => each.read)),
    putBack: (draft, files) => {
      if (files.length === 0) return;
      ahead -= files.length;
      const chips = files.map((info, index) => engineChip(info, `file-${ahead + index}`));
      put(draft, [...chips, ...get(draft)]);
    },
    copy: async (files) => {
      const at = generation;
      const written: PickedFile[] = [];
      const discard = () => {
        for (const file of written) pickers.remove(file.uri);
      };
      try {
        for (const file of files) {
          if (!pickers.write) throw new Error("No copies are written here.");
          const uri = await pickers.write(file.content);
          written.push({
            name: file.fileName,
            mimeType: file.mimeType,
            bytes: sizeOf(file.content),
            uri,
          });
        }
      } catch (error) {
        discard();
        throw error;
      }
      return {
        keep: (draft, held) => {
          store.release(held.map((file) => file.id));
          if (ended(draft, at)) return discard();
          if (written.length === 0) return;
          put(draft, [
            ...get(draft),
            ...written.map((file): Chip => ({
              key: `file-${(next += 1)}`,
              ...own(file),
              error: null,
            })),
          ]);
        },
        discard,
      };
    },
    forget: () => {
      generation += 1;
      forgotAt = generation;
      for (const chips of drafts.values()) for (const chip of chips) pickers.remove(chip.uri);
      keeping?.pickers.kept(keeping.folder, []);
      drafts.clear();
      notify();
    },
    forgetGateway: (gatewayId) => {
      erasedAt.set(gatewayId, ++generation);
      for (const [key, chips] of drafts) {
        if (gatewayOf(key) !== gatewayId) continue;
        // Keep the list until the copies are gone, so a failed delete can be retried.
        for (const chip of chips) pickers.remove(chip.uri, true);
        drafts.delete(key);
      }
      notify();
    },
    drop: (draft) => {
      generation += 1;
      droppedAt.delete(draft);
      droppedAt.set(draft, generation);
      while (droppedAt.size > MAX_DROPPED) droppedAt.delete(droppedAt.keys().next().value!);
      for (const chip of get(draft)) pickers.remove(chip.uri);
      put(draft, NONE);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
