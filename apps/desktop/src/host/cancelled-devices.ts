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
  /** Only evidence for the lifetime of the store that reserved this SSH pairing. */
  sshRun?: string;
};
type Saved = { engineId?: string; device: { id: string; token: string } };
const kept = (list: Saved[], entry: Cancelled) =>
  list.some(
    ({ device, engineId }) =>
      device.token !== "" &&
      device.id === entry.deviceId &&
      (engineId === undefined || engineId === entry.engineId),
  );
const MAX_PENDING = 100;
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
        resolve(frame.ok === true);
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

/** The device hash, optionally followed by the UUID of an interrupted write. */
const REMOVAL =
  /^[a-f0-9]{32}(?:\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})?$/;

/** One sealed file per cancellation, so another computer's try never rewrites it. */
export function cancelledDevices(path: string, box: SecretBox | null) {
  // Reserve before sending a code. A late yes exchanges its reservation for the device,
  // so even a failed removal and failed write together can never displace an older one.
  const held = new Map<string, { computer: string; entry?: Cancelled }>();
  const writes = new Map<string, Promise<void>>();
  const run = randomUUID();
  let protectedList: ((freshSSH: boolean) => Promise<Saved[] | null>) | undefined;
  // The first list read can be waiting on secure storage long after this connection ends.
  const savedBeforeRemoval = async (signal: AbortSignal, freshSSH: boolean) => {
    if (!protectedList) return [];
    if (signal.aborted) return null;
    const stopped = Promise.withResolvers<null>();
    const stop = () => stopped.resolve(null);
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([protectedList(freshSSH), stopped.promise]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
  const prefix = (engineId: string) => `${basename(path)}.cancelled-${hash(engineId)}-`;
  const file = ({ engineId, deviceId }: Cancelled) => prefix(engineId) + hash(deviceId);
  const at = (name: string) => join(dirname(path), name);

  const track = (name: string, task: Promise<void>) => {
    const writing: Promise<void> = task
      .catch(() => {})
      .finally(() => {
        if (writes.get(name) === writing) writes.delete(name);
      });
    writes.set(name, writing);
    return writing;
  };
  const seal = (name: string, entry: Cancelled) => {
    if (!box || writes.has(name) || writes.size >= MAX_PENDING) return;
    const save = async () => {
      if (!(await box.available())) return;
      const data = await box.encrypt(JSON.stringify(entry));
      if (!held.has(name)) return;
      const next = at(`${name}.${randomUUID()}`);
      const handle = await open(next, "wx", 0o600);
      try {
        await handle.writeFile(data).finally(() => handle.close());
        await rename(next, at(name));
      } catch {
        await rm(next, { force: true });
        return;
      }
      // Removal could have finished during the write.
      if (!held.delete(name)) await rm(at(name), { force: true });
    };
    track(name, save());
  };
  const forget = (entry: Cancelled) => {
    const name = file(entry);
    if (!held.delete(name) && box) return track(name, rm(at(name), { force: true }));
  };

  return {
    /** A saved device wins over a stale pending removal. Null means the list is locked. */
    protect(read: (freshSSH: boolean) => Promise<Saved[] | null>) {
      protectedList = read;
    },
    saved(list: Saved[]) {
      for (const { entry } of held.values()) if (entry && kept(list, entry)) forget(entry);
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
    reserve(computer: string, source: "ssh" | "code" = "ssh"): RemovalSlot | { waiting: string } {
      if (held.size >= MAX_PENDING) {
        return { waiting: held.values().next().value!.computer };
      }
      const id = randomUUID();
      held.set(id, { computer });
      return {
        release() {
          held.delete(id);
        },
        remember(entry) {
          if (!held.delete(id)) return;
          // A successful seal frees the slot, so keep the run marker inside the sealed record.
          if (protectedList && source === "ssh") entry = { ...entry, sshRun: run };
          const name = file(entry);
          held.set(name, { computer, entry });
          seal(name, entry);
        },
      };
    },
    forget,
    async flush() {
      // Writes for devices already removed can still occupy every place. Give each
      // device held at the start one turn, even if it has to wait for those writes.
      for (const name of [...held.keys()]) {
        if (writes.has(name)) continue;
        // Deletions count too, and another flush can take the place that just opened.
        while (writes.size >= MAX_PENDING) await Promise.race(writes.values());
        const entry = held.get(name)?.entry;
        if (entry) seal(name, entry);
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
      if (box) {
        const files = await readdir(dirname(path), { withFileTypes: true }).catch(() => []);
        for (const file of files) {
          const { name } = file;
          if (file.isFile() && name.startsWith(start) && REMOVAL.test(name.slice(start.length)))
            names.add(name);
        }
      }
      for (const name of names) {
        if (signal.aborted) return;
        // One app owns this data folder. A temporary file outside its live writes may be
        // complete if the previous run stopped just before rename. Verify it like the final file.
        const final = name.slice(0, start.length + 32);
        if (name !== final && writes.has(final)) continue;
        try {
          let entry = held.get(name)?.entry;
          if (entry) seal(name, entry);
          else {
            if (!box || !(await box.available()) || signal.aborted) continue;
            entry = JSON.parse(await box.decrypt(await readFile(at(name)))) as Cancelled;
            if (
              entry.engineId !== engineId ||
              typeof entry.key !== "string" ||
              !PIN_PATTERN.test(entry.key) ||
              typeof entry.token !== "string" ||
              typeof entry.deviceId !== "string" ||
              file(entry) !== final
            )
              continue;
          }
          // A different listener can refuse a live session as an unknown credential.
          const { via } = entry;
          if (!routes.includes(via) || (key !== undefined && entry.key !== key)) continue;
          const list = await savedBeforeRemoval(signal, entry.sshRun === run);
          if (signal.aborted) return;
          if (list === null) continue;
          if (
            kept(list, entry) ||
            (await revokeCancelled(entry, (key) => dial(key, via), waitMs, signal, true))
          ) {
            if (name === final) await forget(entry);
            else await rm(at(name), { force: true });
          }
        } catch {
          // Keep it for the next connection. This one can still go ahead.
        }
      }
    },
  };
}
