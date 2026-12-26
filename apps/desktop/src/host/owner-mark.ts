// Settings › Computers › a computer › Mark this Mac as yours, on the desktop host: this app's own
// device on the engine in use, marked as the owner's own with a code the engine gives it alone. The
// code is typed in the administrator's Terminal there, or in the owner's app there. The line for
// Terminal is built here from one fixed pattern (`markLine`): the engine gives at most its
// program's path, and a window never gives any of it. The code goes to the window that asked, and
// nowhere else: it is in no log, no file and no state.

import {
  isDeviceName,
  isMarkCode,
  type OwnMark,
  type OwnMarkCode,
  type OwnMarkEnd,
  type PairedDeviceChange,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { markLine } from "@clawtrate/machines";
import { connectionOf, failedWith, sameConnection, type DevicesOn } from "./paired-devices.ts";

/** How long the engine keeps a code. */
export const CODE_LASTS_MS = 5 * 60_000;

/** The host's side of this device's own mark, each answered for the app's own page only (`caller`). */
export interface OwnMarkHost {
  read(caller: () => boolean): Promise<OwnMark>;
  code(caller: () => boolean): Promise<OwnMarkCode>;
  /** How the request with that id ended, once it has. */
  ended(id: string): Promise<OwnMarkEnd>;
  /** Opens Terminal with the line of the code waiting now, on the computer with that id. */
  terminal(homeId: string, caller: () => boolean): Promise<boolean>;
  drop(caller: () => boolean): Promise<PairedDeviceChange>;
}

export interface OwnMarkOptions {
  /** Opens this Mac's Terminal with a line; without it, the line is only copied. */
  openTerminal?: (line: string) => Promise<boolean>;
  /** The line is for a shell of Windows here. */
  windows?: boolean;
  now?: () => number;
}

/** A code asked for on one connection, until its request ends. */
type Request = {
  id: string;
  client: EngineClient;
  /** What Terminal opens with, and for which computer; null when it can't. */
  opens: { homeId: string; line: string } | null;
  open: boolean;
  ended: Promise<OwnMarkEnd>;
  end(how: OwnMarkEnd): void;
};

/** The computer whose line this Mac's own Terminal can run: over SSH, or this Mac itself. */
const reached = ({ ssh, thisMac }: DevicesOn) => ssh ?? thisMac;

/** A value the engine answered with, as its fields. */
const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export function ownMarkHost(
  on: () => DevicesOn | null,
  { openTerminal, windows = false, now = Date.now }: OwnMarkOptions = {},
): OwnMarkHost {
  let made = 0;
  /** The latest request: a newer one takes its place, there as here. */
  let latest: Request | null = null;

  /** Where this app is a device, connected; null on this computer's own engine. */
  const here = () => {
    const at = on();
    if (at === null || at.self === null) return null;
    const connection = connectionOf(at.client);
    return connection === null ? null : { at, connection };
  };
  /** Whether that is still the device and connection in use. */
  const still = (was: NonNullable<ReturnType<typeof here>>) => {
    const is = here();
    return (
      is !== null &&
      is.at.client === was.at.client &&
      is.at.self === was.at.self &&
      sameConnection(is.connection, was.connection)
    );
  };

  const follow = (
    { at, connection }: NonNullable<ReturnType<typeof here>>,
    opens: Request["opens"],
  ): Request => {
    const { client } = at;
    const { promise, resolve } = Promise.withResolvers<OwnMarkEnd>();
    const request: Request = {
      id: `code-${++made}`,
      client,
      opens,
      open: true,
      ended: promise,
      end(how) {
        if (!request.open) return;
        request.open = false;
        unheard();
        unfollow();
        resolve(how);
      },
    };
    const unheard = client.onMarkEnded((how) => request.end(how));
    // Its end is told only on a connection open then: once this one goes, nothing more is known.
    const unfollow = client.store.subscribe(() => {
      const current = connectionOf(client);
      if (current === null || !sameConnection(current, connection)) request.end("lost");
    });
    return request;
  };

  return {
    async read(caller) {
      const none: OwnMark = { kind: "none" };
      const unread: OwnMark = { kind: "none", unread: true };
      const was = here();
      if (!caller() || was === null) return none;
      let answer: Record<string, unknown>;
      try {
        answer = fieldsOf(await was.at.client.call("device.owner.get", {}));
      } catch {
        // An engine from before it, too: nothing is offered.
        return unread;
      }
      if (!caller()) return none;
      if (!still(was)) return unread;
      if (answer.mine === true) return { kind: "mine" };
      if (answer.mine !== false) return unread;
      if (answer.terminal === "yes") return { kind: "offered", by: "terminal" };
      if (answer.app === true) return { kind: "offered", by: "app" };
      return answer.terminal === "unconfirmable" || answer.terminal === "not-administrator"
        ? { kind: answer.terminal }
        : none;
    },
    async code(caller) {
      const failed: OwnMarkCode = { kind: "failed" };
      const was = here();
      if (!caller() || was === null) return failed;
      let answer: Record<string, unknown>;
      try {
        answer = fieldsOf(await was.at.client.call("device.owner.ask", {}));
      } catch {
        return failed;
      }
      const { code, expiresAt, terminal, app, name, program } = answer;
      if (!caller() || !still(was) || !isMarkCode(code)) return failed;
      // As it is now, whatever the row was read as. With neither, there is nowhere to type it.
      const by = terminal === "yes" ? "terminal" : app === true ? "app" : null;
      if (by === null) return failed;
      const line = by === "terminal" ? markLine(program, was.at.ssh?.name ?? null, windows) : null;
      const home = reached(was.at);
      const opens =
        line !== null && home !== undefined && openTerminal !== undefined
          ? { homeId: home.homeId, line }
          : null;
      latest?.end("replaced");
      latest = follow(was, opens);
      const at = now();
      return {
        kind: "made",
        id: latest.id,
        code,
        // That computer's clock may be set differently: a time past what a code lasts isn't said.
        expiresAt:
          typeof expiresAt === "number" && expiresAt > at && expiresAt <= at + CODE_LASTS_MS
            ? expiresAt
            : at + CODE_LASTS_MS,
        by,
        ...(by === "terminal" && app === true && { app }),
        ...(typeof name === "string" && isDeviceName(name) && { name }),
        command: line === null ? null : { line, reaches: home !== undefined },
        opens: opens !== null,
      };
    },
    ended: (id) => (latest?.id === id ? latest.ended : Promise.resolve("lost")),
    async terminal(homeId, caller) {
      const request = latest;
      if (!caller() || request === null || !request.open || request.opens === null) return false;
      const at = on();
      if (at?.client !== request.client || reached(at)?.homeId !== homeId) return false;
      if (request.opens.homeId !== homeId || openTerminal === undefined) return false;
      return openTerminal(request.opens.line);
    },
    async drop(caller) {
      const was = here();
      if (!caller() || was === null) return { kind: "failed", reason: "other" };
      try {
        await was.at.client.call("device.owner.drop", {});
      } catch (error) {
        return failedWith(error);
      }
      return { kind: "done" };
    },
  };
}
