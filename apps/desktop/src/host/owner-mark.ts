// Settings › Computers › a computer › Mark this Mac as yours, on the desktop host: this app's own
// device on the engine in use, marked as the owner's own with a code the engine gives it alone. With
// that computer's password, given here over SSH, the host gives the code itself
// (`administrator-steps.ts`). Else it is typed in the owner's app there, or in the
// administrator's Terminal there. The line for either is built here from one fixed pattern: the
// engine gives at most its program's path, and a window never gives any of it. A code shown goes to
// the window that asked, and nowhere else: it is in no log, no file and no state.

import {
  isDeviceName,
  isMarkCode,
  type OwnMark,
  type OwnMarkAsk,
  type OwnMarkCode,
  type OwnMarkEnd,
  type OwnMarkTry,
  type PairedDeviceChange,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import {
  isEngineProgram,
  markLine,
  markStep,
  type AdministratorStep,
  type KnownThere,
  type MarkAnswer,
} from "@clawtrate/machines";
import type { AdministratorSteps } from "./administrator-steps.ts";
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
  /**
   * Looks whether SSH reaches the computer with that id as this app knows it. Its password is taken
   * only once that was so, on that connection, until `stop`.
   */
  ask(homeId: string, caller: () => boolean): Promise<OwnMarkAsk>;
  /** Marks it with that computer's password. */
  password(homeId: string, password: string, caller: () => boolean): Promise<OwnMarkTry>;
  /** Asks for no password any more, and calls off its run that hasn't marked it yet. */
  stop(): void;
  drop(caller: () => boolean): Promise<PairedDeviceChange>;
}

export interface OwnMarkOptions {
  /** Opens this Mac's Terminal with a line; without it, the line is only copied. */
  openTerminal?: (line: string) => Promise<boolean>;
  /** Without them, a computer's password is given in Terminal alone. */
  steps?: AdministratorSteps;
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

/** Where a password may be given: what was looked at, and what the person was told. */
type Asking = {
  id: string;
  was: Here;
  homeId: string;
  name: string;
  known: KnownThere;
  sends: boolean;
  open: boolean;
  ended: Promise<OwnMarkEnd>;
  /** `lost`: its connection went. `replaced`: it was called off. */
  end(how: "lost" | "replaced"): void;
};

/** Where this app is a device, and its connection then. */
type Here = { at: DevicesOn; connection: NonNullable<ReturnType<typeof connectionOf>> };

/** The computer whose line this Mac's own Terminal can run: over SSH, or this Mac itself. */
const reached = ({ ssh, thisMac }: DevicesOn) => ssh ?? thisMac;

/** A value the engine answered with, as its fields. */
const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export function ownMarkHost(
  on: () => DevicesOn | null,
  { openTerminal, steps, windows = false, now = Date.now }: OwnMarkOptions = {},
): OwnMarkHost {
  let made = 0;
  /** The latest request: a newer one takes its place, there as here. */
  let latest: Request | null = null;
  /** The computer whose password is asked for now. */
  let asking: Asking | null = null;
  /** How often it was called off: a look under way then leads to no question. */
  let stops = 0;

  /** Where this app is a device, connected; null on this computer's own engine. */
  const here = (): Here | null => {
    const at = on();
    if (at === null || at.self === null) return null;
    const connection = connectionOf(at.client);
    return connection === null ? null : { at, connection };
  };
  /** Whether that is still the device and connection in use. */
  const still = (was: Here) => {
    const is = here();
    return (
      is !== null &&
      is.at.client === was.at.client &&
      is.at.self === was.at.self &&
      sameConnection(is.connection, was.connection)
    );
  };

  const follow = ({ at, connection }: Here, opens: Request["opens"]): Request => {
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

  /** A password asked for from now on, until the connection it was looked at on goes, or `stop`. */
  const askNow = (looked: Pick<Asking, "was" | "homeId" | "name" | "known" | "sends">): Asking => {
    const { promise, resolve } = Promise.withResolvers<OwnMarkEnd>();
    const next: Asking = {
      ...looked,
      id: `ask-${++made}`,
      open: true,
      ended: promise,
      end(how) {
        next.open = false;
        unfollow();
        resolve(how);
      },
    };
    const unfollow = looked.was.at.client.store.subscribe(() => {
      if (next.open && !still(looked.was)) next.end("lost");
    });
    return next;
  };

  /** One try with that computer's password: a code asked for, given there over SSH, and heard. */
  const tryWith = async (
    { was, name, known, sends: told }: Asking,
    caller: () => boolean,
    there: AdministratorSteps["there"],
    password: string,
  ): Promise<OwnMarkTry> => {
    const { client, self } = was.at;
    const asked: { request: Request; step: AdministratorStep<MarkAnswer> }[] = [];
    const make = async (): Promise<AdministratorStep<MarkAnswer> | null> => {
      const answer = fieldsOf(await client.call("device.owner.ask", {}));
      const { code, terminal, name: deviceName, program, sends } = answer;
      if (!caller() || !still(was) || !isMarkCode(code) || terminal !== "yes") return null;
      if (typeof deviceName !== "string" || typeof program !== "string" || self === null)
        return null;
      // The person sees the sentence first, then presses again.
      if (sends === true && !told) return null;
      latest?.end("replaced");
      latest = follow(was, null);
      const step = markStep({ program, code, deviceId: self, deviceName, toldSends: told });
      if (step !== null) asked.push({ request: latest, step });
      return step;
    };
    const ran = await there(name, known, password, make, () => caller() && still(was));
    if (ran.kind === "answered" && ran.answer === "marked") return { kind: "marked" };
    const [made] = asked;
    // Without the yes nothing was marked, and with that connection gone it isn't tried again here.
    const broke = ["stopped", "wrong", "failed", "answered"].includes(ran.kind);
    if (broke && made?.step.sent !== true && caller() && !still(was)) return { kind: "lost" };
    if (ran.kind !== "answered" && ran.kind !== "failed")
      return { kind: ran.kind === "unasked" ? "unconfirmable" : ran.kind };
    if (made === undefined) return { kind: "failed" };
    // It broke off without an answer: the engine may still have marked it, and say so here.
    try {
      const { mine } = fieldsOf(await client.call("device.owner.get", {}));
      if (mine === true && still(was)) return { kind: "marked" };
    } catch {
      // Not known, as before.
    }
    const end = made.request.open ? null : await made.request.ended;
    if (end === "marked") return { kind: "marked" };
    return {
      kind: end === "lost" || (end === null && ran.kind === "answered") ? "unknown" : "failed",
    };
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
      if (answer.terminal === "yes") {
        // An engine from before it says no program: it hears a code from its Terminal alone.
        const asks = isEngineProgram(answer.program) && was.at.ssh?.key !== undefined && steps;
        return { kind: "offered", by: asks ? "password" : "terminal" };
      }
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
    ended: (id) =>
      [latest, asking].find((each) => each?.id === id)?.ended ?? Promise.resolve("lost"),
    async terminal(homeId, caller) {
      const request = latest;
      if (!caller() || request === null || !request.open || request.opens === null) return false;
      const at = on();
      if (at?.client !== request.client || reached(at)?.homeId !== homeId) return false;
      if (request.opens.homeId !== homeId || openTerminal === undefined) return false;
      return openTerminal(request.opens.line);
    },
    async ask(homeId, caller) {
      const was = here();
      const { homeId: id, name, key } = was?.at.ssh ?? {};
      if (!caller() || was === null || !steps || id !== homeId) return { kind: "failed" };
      if (name === undefined || key === undefined) return { kind: "failed" };
      const before = stops;
      const { client, self } = was.at;
      let answer: Record<string, unknown>;
      try {
        answer = fieldsOf(await client.call("device.owner.get", {}));
      } catch {
        return { kind: "failed" };
      }
      const { mine, terminal, program } = answer;
      if (mine === false && (terminal === "unconfirmable" || terminal === "not-administrator"))
        return { kind: terminal };
      const engineId = client.state.connection.gatewayId;
      if (mine !== false || terminal !== "yes" || !isEngineProgram(program) || !engineId)
        return { kind: "failed" };
      if (self === null) return { kind: "failed" };
      const engine = { engineId, key, deviceId: self };
      const found = await steps.look(name, engine, program);
      if (!caller() || !still(was) || stops !== before) return { kind: "failed" };
      if (found.kind !== "there") return found;
      const { account, keys } = found;
      const sends = answer.sends === true;
      const looked = { was, homeId, name, known: { ...engine, account, keys }, sends };
      // Looked at again while the sheet is open: the same sheet goes on.
      if (asking?.open && asking.homeId === homeId && still(asking.was))
        Object.assign(asking, looked);
      else {
        asking?.end("replaced");
        asking = askNow(looked);
      }
      return { kind: "asks", id: asking!.id, account, ...(sends && { sends }) };
    },
    async password(homeId, password, caller) {
      if (!caller() || !steps || !asking?.open || asking.homeId !== homeId)
        return { kind: "failed" };
      if (!still(asking.was) || here()?.at.ssh?.homeId !== homeId) return { kind: "failed" };
      return tryWith(asking, caller, steps.there, password);
    },
    stop() {
      stops += 1;
      steps?.stop();
      asking?.end("replaced");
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
