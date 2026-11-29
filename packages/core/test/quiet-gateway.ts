// A gateway for the quiet-line reads (F-560, F-590): a task list and histories the test writes
// into as the gateway does. A row written moves its task's `updatedAt` after it and becomes its
// preview, but no `sessions.changed` says so; the list is read again on the next event
// (docs/research/skill-notes.md). The rows are the shape development gateways return.

import { ClawtrateClient, QUIET_TAIL_ROWS, type ClientOptions } from "../src/index.ts";
import { FAST } from "./client-harness.ts";
import {
  FakeGateway,
  GatewayError,
  guidesOptions,
  helloOk,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

export const PIP_KEY = "agent:pip:trail";
/** The gateway's clock: rows and the list are its times. */
export const T = 1_790_000_000_000;
const REVIEW = "0357efcc-6ce0-4f3f-9f39-c9cd6905189a";
const NOTE_KEY = `skill-workshop-notice:skill-workshop-review:${REVIEW}`;
export const NOTE_TEXT =
  '💾 Learned: created `trail-check` (check the trail before a hike). Say "undo" to revert this skill change.';
/** The gateway's preview of the note: its code marks taken off. */
export const NOTE_LISTED =
  '💾 Learned: created trail-check (check the trail before a hike). Say "undo" to revert this skill change.';

/** The note as OpenClaw 2026.11.10 writes it, with the skill workshop's mark, unless `marked` is false. */
export const note = (at: number, marked = true) => ({
  role: "assistant",
  content: [{ type: "text", text: NOTE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: NOTE_KEY,
  __openclaw: { id: `n-${at}`, idempotencyKey: NOTE_KEY, recordTimestampMs: at },
  ...(marked
    ? {
        openclawDeliveryMirror: {
          kind: "plugin-notice",
          pluginId: "skill-workshop",
          type: "skills-changed",
          data: {
            agentId: "pip",
            runId: `skill-workshop-review:${REVIEW}`,
            skills: [
              { name: "trail-check", action: "created", summary: "check the trail before a hike" },
            ],
          },
        },
      }
    : {}),
});

export const reply = (text: string, at: number) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  timestamp: at,
  __openclaw: { id: `a-${at}`, runId: `r-${at}`, recordTimestampMs: at },
});

/** An update this device's press made and followed, whose notice the gateway wrote (F-590). */
export const RUN = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
export const UPDATE_TEXT = "✅ OpenClaw updated.";
export const updateNotice = (at: number) => ({
  role: "assistant",
  content: [{ type: "text", text: UPDATE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: `update-run-finished:${RUN}`,
  __openclaw: { id: `u-${at}`, idempotencyKey: `update-run-finished:${RUN}` },
});
/** This device's record of that run on gateway `gatewayId`, as the host keeps it. */
export const followedRun = (gatewayId: string, succeededAt: number) =>
  JSON.stringify({
    runs: [{ gatewayId, runId: RUN, to: "2026.11.10", at: Date.now(), succeededAt }],
  });

/** The gateway's preview of a row: its text, flattened as the gateway does for these rows. */
const previewOf = (row: { content: Array<{ text: string }> }) =>
  row.content[0]!.text.replace(/`([^`]*)`/g, "$1");

export class QuietGateway {
  readonly fake = new FakeGateway();
  readonly rows = new Map<string, Record<string, unknown>>();
  readonly histories = new Map<string, unknown[]>();
  /** A read of a task's last rows is refused. */
  failTails = false;
  /** Reads of a task's last rows wait for this before they answer. */
  holdTails: Promise<void> | null = null;
  /**
   * The bot's skill changes (`skills.workshop.changes`): by default the review's change that
   * wrote the note, `[]` for none, `"refused"`, or `"slow"` for a list that never answers.
   */
  skillChanges: unknown[] | "refused" | "slow" = [
    {
      agentId: "pip",
      skillName: "trail-check",
      action: "create",
      actor: "review",
      summary: "check the trail before a hike",
      createdAtMs: T + 39_000,
      sessionKey: PIP_KEY,
      runId: `skill-workshop-review:${REVIEW}`,
    },
  ];

  /** `version`: the OpenClaw it reports; 2026.11.10 marks its skill notes, 2026.10.6 doesn't. */
  constructor(identity: string, version = "2026.11.10") {
    const fake = this.fake;
    fake.connectReply = (params) => {
      const { scopes } = params as { scopes: string[] };
      const hello = helloOk(scopes, "device-token");
      return {
        ok: true,
        payload: { ...hello, server: { ...hello.server, version } },
      };
    };
    const list = () => ({ sessions: [...this.rows.values()], hasMore: false });
    fake.handlers["agents.list"] = () => ({
      defaultId: "pip",
      agents: [{ id: "pip", identity: { name: "Pip" } }],
    });
    fake.handlers["sessions.list"] = list;
    fake.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: list() });
    fake.handlers["gateway.identity.get"] = () => ({ deviceId: identity });
    fake.handlers["skills.workshop.changes"] = () => {
      if (this.skillChanges === "slow") return new Promise(() => {});
      if (this.skillChanges === "refused")
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: "missing scope: operator.read",
        });
      return { changes: this.skillChanges };
    };
    fake.handlers["chat.history"] = async (params) => {
      const { sessionKey, limit } = params as { sessionKey: string; limit: number };
      const tail = limit === QUIET_TAIL_ROWS;
      if (tail && this.holdTails) await this.holdTails;
      if (tail && this.failTails) throw new Error("unavailable");
      const all = this.histories.get(sessionKey) ?? [];
      const page = all.slice(-limit);
      return { sessionKey, messages: page, hasMore: page.length < all.length };
    };
  }

  /** A task listed with nothing in it yet, unread by the gateway's word. */
  task(key: string, extra: Record<string, unknown> = {}): void {
    this.rows.set(key, { key, sessionId: `s-${key}`, updatedAt: T, unread: true, ...extra });
    this.histories.set(key, []);
  }

  /** The gateway writes a row into a task: `updatedAt` stamped just after, the row its preview. */
  write(key: string, row: { timestamp: number; content: Array<{ text: string }> }): void {
    this.histories.get(key)!.push(row);
    this.rows.set(key, {
      ...this.rows.get(key),
      updatedAt: row.timestamp + 5,
      lastMessagePreview: previewOf(row),
    });
  }

  /** Another event: the client reads the list again, as it does on a `sessions.changed` it can't merge. */
  relist(): void {
    this.fake.emit("sessions.changed", { reason: "other" });
  }

  /** The reads of a task's last rows so far. */
  tailReads(key = PIP_KEY): number {
    return this.fake.calls("chat.history").filter((params) => {
      const { sessionKey, limit } = params as { sessionKey: string; limit: number };
      return sessionKey === key && limit === QUIET_TAIL_ROWS;
    }).length;
  }
}

export const URL_A = "ws://127.0.0.1:19001";
export const URL_B = "ws://127.0.0.1:19002";

/** The phone's paired storage, read-only, for both addresses. */
export function phoneStorage(extra: Record<string, string> = {}) {
  const record = JSON.stringify({
    token: "device-token",
    grantedScopes: ["operator.read"],
    heldScopes: ["operator.read"],
  });
  return memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: record,
    [tokenKey(URL_B)]: record,
    ...extra,
  });
}

/** A client as the phone runs it, read-only, connected to `a` (and able to switch to `b`). */
export async function phoneClient(
  a: QuietGateway,
  options: {
    b?: QuietGateway;
    storage?: ReturnType<typeof memoryStorage>;
    client?: ClientOptions;
    /** False for a host that asks for no reads of tasks' last rows. */
    readsTails?: boolean;
    /** False when the gateway isn't named at first: ready is enough. */
    named?: boolean;
  } = {},
) {
  const storage = options.storage ?? phoneStorage();
  const host = {
    ...testHost(a.fake, storage),
    createWebSocket: (url: string) =>
      (url === URL_B && options.b ? options.b : a).fake.createWebSocket(url),
  };
  const client = new ClawtrateClient(host, {
    ...FAST,
    ...guidesOptions(storage),
    readOnly: true,
    // The phone has read every task, unless a test says which.
    ...(options.readsTails === false ? {} : { readQuietTail: () => true }),
    ...options.client,
  });
  await client.start();
  await until(
    () =>
      client.state.discovery.status === "ready" &&
      (options.named === false || client.state.connection.gatewayId !== null),
  );
  return { client, storage };
}
