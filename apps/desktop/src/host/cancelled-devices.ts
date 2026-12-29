// A yes can arrive while Cancel closes the socket. Keep a sign-in that couldn't be ended then
// apart from the machines the app can use. It can only end itself, on the engine that made it.
import type { SecretBox } from "@clawtrate/core/node";
import { PIN_PATTERN, type EngineSocket } from "@clawtrate/engine-client";
import { ENGINE_PROTOCOL, type ClientFrame, type ServerFrame } from "@clawtrate/engine/wire";
import { createHash, randomUUID } from "node:crypto";
import { open, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type Cancelled = {
  engineId: string;
  key: string;
  deviceId: string;
  token: string;
  /** A setup code's address or the LAN listener. Absent for SSH and codes made without a host. */
  via?: string;
  /** A display name, never the setup link. Older records have none. */
  computer?: string;
};
type Pending = Cancelled & { origin?: "ssh" | "code" };
type Saved = { engineId?: string; device: { id: string; token: string } };
const kept = (list: Saved[], entry: Pick<Cancelled, "engineId" | "deviceId">) =>
  list.some(
    ({ device, engineId }) =>
      device.token !== "" &&
      device.id === entry.deviceId &&
      (engineId === undefined || engineId === entry.engineId),
  );
const MAX_PENDING = 100;
/** The engine's answer when the device has already gone. */
export const NO_SUCH_DEVICE = "No such device.";
export type RemovalSlot = {
  remember(entry: Cancelled): void;
  release(): void;
};
type Dial = (key: string) => EngineSocket;

/** No ordinary client: it would follow the shell and send other calls as soon as it got in. */
export async function revokeCancelled(
  { engineId, key, deviceId, token }: Cancelled,
  dial: Dial,
  waitMs: number,
  signal: AbortSignal,
  retry = false,
): Promise<boolean> {
  if (signal.aborted) return false;
  const socket = dial(key);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const failed = () => resolve(false);
  // On a later connection SSH has its own deadline, extended while Tailscale waits for a
  // check. Start the revoke's clock only after that and the engine key check have finished.
  let timer = retry ? undefined : setTimeout(failed, waitMs);
  signal.addEventListener("abort", failed, { once: true });
  const send = (frame: ClientFrame) => socket.send(JSON.stringify(frame));
  let asked = false;
  socket.onclose = failed;
  socket.onerror = failed;
  socket.onopen = () => {
    timer ??= setTimeout(failed, waitMs);
    send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  };
  socket.onmessage = ({ data }: { data: unknown }) => {
    try {
      const frame = JSON.parse(String(data)) as ServerFrame;
      // A manual removal, or the first try got through and only its answer was lost.
      if (frame.t === "refused")
        return resolve(frame.reason === "revoked" || (!asked && frame.reason === "credential"));
      if (!asked && frame.t === "welcome") {
        if (frame.engineId !== engineId || frame.protocol !== ENGINE_PROTOCOL) return failed();
        asked = true;
        send({ t: "call", id: "cancel", kind: "device.revoke", payload: { deviceId } });
      } else if (asked && frame.t === "answer" && frame.id === "cancel") {
        resolve(frame.ok === true || (frame.ok === false && frame.reason === NO_SUCH_DEVICE));
      }
    } catch {
      failed();
    }
  };
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", failed);
    socket.onopen = socket.onmessage = null;
    socket.close();
  }
}

const hash = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 32);

/** Engine and device hashes, optionally followed by the UUID of an interrupted write. */
const REMOVAL =
  /^[a-f0-9]{32}-[a-f0-9]{32}(?:\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})?$/;

/** One sealed file per cancellation, so another computer's try never rewrites it. */
export function cancelledDevices(path: string, box: SecretBox | null) {
  // Reserve before sending a code. A late yes exchanges its reservation for the device,
  // so even a failed removal and failed write together can never displace an older one.
  const held = new Map<string, { computer: string; entry?: Pending; mayHaveFile?: true }>();
  const writes = new Map<string, Promise<void>>();
  let protectedList: ((ssh: boolean) => Promise<Saved[] | null>) | undefined;
  // Both the removal and the saved list can wait on secure storage past this connection.
  const untilAborted = async <T>(signal: AbortSignal, read: () => Promise<T>) => {
    if (signal.aborted) return null;
    const stopped = Promise.withResolvers<null>();
    const stop = () => stopped.resolve(null);
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([read(), stopped.promise]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
  const savedBeforeRemoval = (signal: AbortSignal, ssh: boolean) =>
    untilAborted(signal, () => protectedList?.(ssh) ?? Promise.resolve([]));
  const base = `${basename(path)}.cancelled-`;
  const prefix = (engineId: string) => `${base}${hash(engineId)}-`;
  const finalName = (name: string) => name.slice(0, base.length + 65);
  const sealedFiles = async (start: string) => {
    if (!box) return [];
    const files = await readdir(dirname(path), { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return files
      .filter(
        (item) =>
          item.isFile() &&
          item.name.startsWith(start) &&
          REMOVAL.test(item.name.slice(base.length)),
      )
      .map((item) => item.name);
  };
  const file = ({ engineId, deviceId }: Pick<Cancelled, "engineId" | "deviceId">) =>
    prefix(engineId) + hash(deviceId);
  const at = (name: string) => join(dirname(path), name);

  // Only the hashed name survives confirmation while its sealed files await deletion.
  const confirmed = new Set<string>();
  // A sealed removal outlives its reservation. Keep only what identifies its computer,
  // without retaining the sign-in or showing anything during the first removal attempt.
  const notices = new Map<string, Omit<Cancelled, "token"> & { trying: boolean }>();
  let changed: (() => void) | undefined;
  // A confirmation or a saved sign-in wins over every outstanding read of that removal.
  type Read = { name: string; device?: Pick<Cancelled, "engineId" | "deviceId"> };
  const reading = new Set<Read>();
  const note = ({ token: _, ...entry }: Pending, trying: boolean) => {
    const notice = { ...entry, trying };
    notices.set(file(entry), notice);
    return notice;
  };
  const clear = (name: string) => {
    for (const read of reading) if (read.name === name) reading.delete(read);
    const notice = notices.get(name);
    if (notices.delete(name) && !notice?.trying) changed?.();
  };
  const unseal = async (name: string, final: string, signal: AbortSignal) => {
    if (!box || !(await box.available()) || signal.aborted) return;
    const bytes = await readFile(at(name), { signal });
    if (signal.aborted) return;
    const entry = JSON.parse(await box.decrypt(bytes)) as Pending;
    if (
      typeof entry.engineId === "string" &&
      entry.engineId &&
      typeof entry.key === "string" &&
      PIN_PATTERN.test(entry.key) &&
      typeof entry.token === "string" &&
      entry.token &&
      typeof entry.deviceId === "string" &&
      entry.deviceId &&
      file(entry) === final
    )
      return entry;
  };
  const restore = async (signal: AbortSignal) => {
    for (const name of await sealedFiles(base).catch(() => [])) {
      if (signal.aborted) return;
      const final = finalName(name);
      if (notices.has(final) || writes.has(final) || confirmed.has(final)) continue;
      const read: Read = { name: final };
      reading.add(read);
      try {
        const entry = await untilAborted(signal, () => unseal(name, final, signal));
        if (!entry || signal.aborted) continue;
        read.device = { engineId: entry.engineId, deviceId: entry.deviceId };
        const saved = await savedBeforeRemoval(
          signal,
          entry.origin === "ssh" && entry.via === undefined,
        );
        // A retry may have finished while secure storage was opening this file.
        if (
          signal.aborted ||
          !reading.has(read) ||
          !saved ||
          kept(saved, entry) ||
          notices.has(final)
        )
          continue;
        note(entry, false);
        changed?.();
      } catch {
        // An unreadable file says nothing about a particular device.
      } finally {
        reading.delete(read);
      }
    }
  };

  const track = (name: string, task: Promise<void>) => {
    const writing: Promise<void> = task
      .catch(() => {})
      .finally(() => {
        if (writes.get(name) === writing) writes.delete(name);
      });
    writes.set(name, writing);
    return writing;
  };
  const removeFiles = async (final: string) => {
    confirmed.add(final);
    // A quit just before rename can leave a temporary copy of the same removal.
    for (const name of await sealedFiles(final)) await rm(at(name), { force: true });
    confirmed.delete(final);
  };
  const seal = (name: string, entry: Pending) => {
    if (!box || writes.has(name) || writes.size >= MAX_PENDING) return;
    const save = async () => {
      if (!(await box.available())) return;
      const data = await box.encrypt(JSON.stringify(entry));
      const slot = held.get(name);
      if (!slot) return;
      // A failed rename can leave the temporary file behind even while we still hold the entry.
      slot.mayHaveFile = true;
      const next = at(`${name}.${randomUUID()}`);
      const handle = await open(next, "wx", 0o600);
      try {
        await handle.writeFile(data).finally(() => handle.close());
        await rename(next, at(name));
      } catch {
        await rm(next, { force: true });
        return;
      }
      held.delete(name);
    };
    track(name, save());
  };
  const forget = (entry: Cancelled) => {
    const name = file(entry);
    clear(name);
    const slot = held.get(name);
    held.delete(name);
    if (!box || confirmed.has(name) || (slot && !slot.mayHaveFile)) return;
    // Confirmation can arrive during the rename or its failed cleanup. Keep the write in
    // the chain that flush waits for, without making confirmation wait on secure storage.
    const writing = writes.get(name);
    if (writing) {
      confirmed.add(name);
      track(
        name,
        writing.then(() => removeFiles(name)),
      );
    } else return track(name, removeFiles(name));
  };

  return {
    follow(refresh: () => void) {
      const stop = new AbortController();
      changed = refresh;
      void restore(stop.signal);
      return () => {
        stop.abort();
        changed = undefined;
      };
    },
    pending(homeOf: (engineId: string, key: string, via?: string) => string | undefined) {
      const result: { homeId?: string; computer?: string }[] = [];
      for (const { trying, engineId, key, via, computer } of notices.values()) {
        if (trying) continue;
        const homeId = homeOf(engineId, key, via);
        if (homeId) {
          if (!result.some((item) => item.homeId === homeId)) result.push({ homeId });
        } else {
          const name = typeof computer === "string" && computer.trim() ? computer : undefined;
          if (!result.some((item) => !item.homeId && item.computer === name))
            result.push(name ? { computer: name } : {});
        }
        if (result.length === MAX_PENDING) break;
      }
      return result;
    },
    /** A saved device wins over a stale pending removal. Null means the list is locked. */
    protect(read: (ssh: boolean) => Promise<Saved[] | null>) {
      protectedList = read;
    },
    saved(list: Saved[]) {
      for (const read of reading) if (read.device && kept(list, read.device)) reading.delete(read);
      for (const { entry } of held.values()) if (entry && kept(list, entry)) forget(entry);
      for (const [name, notice] of notices) if (kept(list, notice)) clear(name);
    },
    get full() {
      return held.size >= MAX_PENDING;
    },
    /** A setup link can show the key before the app has room to send its code and learn the id. */
    heldFor(key: string, via?: string) {
      for (const { entry } of held.values())
        if (entry?.key === key && entry.via === via) return entry.engineId;
      return null;
    },
    reserve(computer: string, origin?: Pending["origin"]): RemovalSlot | { waiting: string } {
      if (held.size >= MAX_PENDING) {
        return { waiting: held.values().next().value!.computer };
      }
      const id = randomUUID();
      held.set(id, { computer });
      let notice: ReturnType<typeof note> | undefined;
      return {
        release() {
          held.delete(id);
          if (notice?.trying) {
            notice.trying = false;
            if (notices.has(file(notice))) changed?.();
          }
        },
        remember(device) {
          if (!held.delete(id)) return;
          const entry = origin
            ? { ...device, origin, ...(origin === "ssh" && { computer }) }
            : device;
          notice = note(entry, true);
          const name = file(entry);
          held.set(name, { computer, entry });
          seal(name, entry);
        },
      };
    },
    forget,
    async flush() {
      // Give each pending save or failed deletion one turn. A file locked at confirmation
      // may be free by quit, even if the app never reconnected to that computer.
      const pending = new Set([...held.keys(), ...confirmed]);
      while (pending.size) {
        for (const name of pending) {
          if (writes.has(name)) {
            // An active save already had its turn. An active deletion may still need a retry.
            if (!confirmed.has(name)) pending.delete(name);
            continue;
          }
          if (writes.size >= MAX_PENDING) break;
          pending.delete(name);
          if (confirmed.has(name)) track(name, removeFiles(name));
          else {
            const entry = held.get(name)?.entry;
            if (entry) seal(name, entry);
          }
        }
        // Every remaining name is waiting for its own deletion or for room to start.
        if (pending.size) await Promise.race(writes.values());
      }
      await Promise.all(writes.values());
    },

    async retry(
      engineId: string,
      dial: (key: string, via?: string) => EngineSocket,
      waitMs: number,
      signal: AbortSignal,
      key?: string,
      routes: readonly (string | undefined)[] = [undefined],
    ) {
      const start = prefix(engineId);
      const names = new Set([...held.keys()].filter((name) => name.startsWith(start)));
      for (const name of confirmed) if (name.startsWith(start)) names.add(name);
      for (const name of await sealedFiles(start).catch(() => [])) {
        // One cleanup covers every copy. Don't ask secure storage about a file it just deleted.
        if (!confirmed.has(finalName(name))) names.add(name);
      }
      for (const name of names) {
        if (signal.aborted) return;
        // One app owns this data folder. A temporary file outside its live writes may be
        // complete if the previous run stopped just before rename. Verify it like the final file.
        const final = finalName(name);
        if (confirmed.has(final)) {
          if (name === final && !writes.has(final)) await track(final, removeFiles(final));
          continue;
        }
        if (writes.has(final) && !held.has(name)) continue;
        const read: Read = { name: final };
        reading.add(read);
        try {
          let entry = held.get(name)?.entry;
          if (entry) seal(name, entry);
          else {
            const opened = await untilAborted(signal, () => unseal(name, final, signal));
            if (!opened || opened.engineId !== engineId) continue;
            entry = opened;
          }
          // A different listener can refuse a live session as an unknown credential.
          const { via } = entry;
          if (!routes.includes(via) || (key !== undefined && entry.key !== key)) continue;
          read.device = { engineId, deviceId: entry.deviceId };
          const list = await savedBeforeRemoval(
            signal,
            entry.origin === "ssh" && via === undefined,
          );
          if (signal.aborted) return;
          if (list === null || !reading.has(read)) continue;
          if (
            kept(list, entry) ||
            (await revokeCancelled(entry, (key) => dial(key, via), waitMs, signal, true).catch(
              () => false,
            ))
          ) {
            await forget(entry);
          } else if (reading.has(read) && !notices.has(final)) {
            // This connection may be the first to open the file after a locked launch.
            note(entry, false);
            changed?.();
          }
        } catch {
          // Keep it for the next connection. This one can still go ahead.
        } finally {
          reading.delete(read);
        }
      }
    },
  };
}
