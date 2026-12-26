// A yes can arrive while Cancel closes the socket. Keep a sign-in that couldn't be ended then
// apart from the machines the app can use. It can only end itself, on the engine that made it.
import type { SecretBox } from "@clawtrate/core/node";
import { PIN_PATTERN, type EngineSocket } from "@clawtrate/engine-client";
import { ENGINE_PROTOCOL, type ClientFrame, type ServerFrame } from "@clawtrate/engine/wire";
import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type Cancelled = { engineId: string; key: string; deviceId: string; token: string };
type Dial = (key: string) => EngineSocket;

/** No ordinary client: it would follow the shell and send other calls as soon as it got in. */
export async function revokeCancelled(
  { engineId, key, deviceId, token }: Cancelled,
  dial: Dial,
  waitMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return false;
  const socket = dial(key);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const failed = () => resolve(false);
  const timer = setTimeout(failed, waitMs);
  signal.addEventListener("abort", failed, { once: true });
  const send = (frame: ClientFrame) => socket.send(JSON.stringify(frame));
  let asked = false;
  socket.onclose = failed;
  socket.onerror = failed;
  socket.onopen = () => send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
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

/** One sealed file per cancellation, so another computer's try never rewrites it. */
export function cancelledDevices(path: string, box: SecretBox | null) {
  // Bound: one per device still to remove that couldn't be sealed for a later launch.
  const held = new Map<string, Cancelled>();
  const prefix = (engineId: string) => `${basename(path)}.cancelled-${hash(engineId)}-`;
  const file = ({ engineId, deviceId }: Cancelled) => prefix(engineId) + hash(deviceId);
  const at = (name: string) => join(dirname(path), name);

  return {
    async remember(entry: Cancelled) {
      const name = file(entry);
      try {
        if (box && (await box.available())) {
          const data = await box.encrypt(JSON.stringify(entry));
          await writeFile(at(name), data, { mode: 0o600, flag: "wx" });
          return;
        }
      } catch {
        // Secure storage or the disk refused the write. Never fall back to plain text.
      }
      held.set(name, entry);
    },

    async retry(engineId: string, dial: Dial, waitMs: number, signal: AbortSignal) {
      const start = prefix(engineId);
      const names = new Set([...held.keys()].filter((name) => name.startsWith(start)));
      if (box) {
        for (const name of await readdir(dirname(path)).catch(() => []))
          if (name.startsWith(start) && /^[a-f0-9]{32}$/.test(name.slice(start.length)))
            names.add(name);
      }
      for (const name of names) {
        if (signal.aborted) return;
        try {
          let entry = held.get(name);
          if (!entry) {
            if (!box || !(await box.available())) continue;
            entry = JSON.parse(await box.decrypt(await readFile(at(name)))) as Cancelled;
            if (
              entry.engineId !== engineId ||
              typeof entry.key !== "string" ||
              !PIN_PATTERN.test(entry.key) ||
              typeof entry.token !== "string" ||
              typeof entry.deviceId !== "string" ||
              file(entry) !== name
            )
              continue;
          }
          if (await revokeCancelled(entry, dial, waitMs, signal)) {
            held.delete(name);
            if (box) await rm(at(name), { force: true });
          }
        } catch {
          // Keep it for the next connection. This one can still go ahead.
        }
      }
    },
  };
}
