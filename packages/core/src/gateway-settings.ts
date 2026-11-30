// OpenClaw's own settings, changed from Clawtrate's Settings (docs/design/gateway-settings.md
// sections 2, 5 and 7). This module owns reading the config, the staged edits, the write with
// `baseHash`, the read-back and the restart watch for every setting no other engine writes.
//
// A change to a setting that applies at once (`reloadKind` `hot` or `none`, reload not off) is
// written on its own. A change that restarts OpenClaw, or whose `reloadKind` can't be read, or
// any change while `gateway.reload.mode` is `off`, waits with the others in the section's foot,
// each with its baseline: the value read when the person made the edit. "Save and restart" reads
// the config again and writes nothing if another device changed a staged setting since; that
// setting then shows both values until the person settles it. Otherwise every staged edit goes
// in one `config.patch` with the fresh read's hash, so OpenClaw restarts once. A write is never
// sent again: one whose answer was lost is read back, and the line says what Clawtrate found.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { openClawAtLeast } from "./gateway-version.ts";
import { asRecord, type RawRecord } from "./mapping.ts";

/** At most this many edits wait for one Save and restart. */
export const MAX_STAGED_SETTINGS = 20;
/** The longest config key Clawtrate stages or writes. */
export const MAX_SETTING_PATH_CHARS = 200;
/** The longest name kept for a setting (OpenClaw's label, or its key's last part). */
export const MAX_SETTING_LABEL_CHARS = 80;
/** The most JSON characters one setting's value may take, staged or written. */
export const MAX_SETTING_VALUE_CHARS = 2_000;
/** The longest gateway refusal kept for one setting. */
export const MAX_SETTING_ISSUE_CHARS = 300;

/** What `config.get` sends in place of every secret (section 1.1). */
export const REDACTED_SECRET = "__OPENCLAW_REDACTED__";

/** One setting's value, as JSON. `null` as a staged value removes the setting. */
export type SettingValue =
  null | boolean | number | string | SettingValue[] | { [key: string]: SettingValue };

/** A setting's value as one read found it; `set` false when the config doesn't hold it. */
export type ReadValue = { value: SettingValue; set: boolean };

/** One edit waiting for Save and restart (section 5). */
export type StagedSetting = {
  /** The config key, as `config.schema.lookup` names it. */
  path: string;
  /** What the person reads for it. */
  label: string;
  /** What Save writes. `null` removes it. */
  value: SettingValue;
  /** What the setting held when the person made the edit. */
  baseline: ReadValue;
  /** Another device changed it since the edit: what it holds now. Save waits until it's settled. */
  since?: ReadValue;
  /** OpenClaw's own refusal of this setting, from the last save. */
  issue?: string;
};

/** One write's outcome: a hot change's, or Save and restart's. */
export type SettingsSave = {
  id: string;
  status:
    | "saving"
    | "restarting"
    | "saved"
    | "changedSince"
    | "notApplied"
    | "unconfirmed"
    | "unreachable"
    | "failed";
  /** What the write sent, by setting. */
  written: Array<{ path: string; label: string; value: SettingValue }>;
  /** Whether the write restarts OpenClaw. */
  restart: boolean;
  /** After `changedSince`: the settings that read back as something else, and what they hold. */
  current: Array<{ path: string; label: string; value: SettingValue; set: boolean }>;
  error: string | null;
  at: number;
  gatewayId: string | null;
};

export type GatewaySettingsState = {
  /** The gateway the staged edits were made on. */
  gatewayId: string | null;
  staged: StagedSetting[];
  save: SettingsSave | null;
};

export const initialGatewaySettings: GatewaySettingsState = {
  gatewayId: null,
  staged: [],
  save: null,
};

/** What `change` did with an edit. */
export type SettingChange = "staged" | "unstaged" | "applied";

export type GatewaySettingsContext = {
  request(method: string, params: unknown): Promise<unknown>;
  get(): GatewaySettingsState;
  update(change: (state: GatewaySettingsState) => GatewaySettingsState): void;
  connected(): boolean;
  admin(): boolean;
  /** The gateway connected now, once named. */
  gatewayNow(): string | null;
  /** The connection's socket number: a read belongs to the socket it was answered on. */
  socketEpoch(): number;
  serverVersion(): string | null;
  now(): number;
  randomId(): string;
  /** Takes credentials out of a gateway's sentence. */
  scrub(text: string): string;
  /** Shorter waits for the read-back (tests): the restart wait and the pause between reads. */
  waits?(): { restartMs: number; pauseMs: number } | undefined;
};

/** Words for running work while OpenClaw restarts, by version (section 7). */
export function restartSentence(version: string | null | undefined): string {
  if (openClawAtLeast(version, 2026, 11, 10))
    return "Saving restarts OpenClaw. Conversations pick up where they left off; tasks a bot started stop and may need starting again.";
  if (openClawAtLeast(version, 2026, 10, 6))
    return "Saving restarts OpenClaw once its bots finish what they're doing, which can take up to 5 minutes.";
  return "Saving restarts OpenClaw. Work running now may be interrupted.";
}

/** The same, said while OpenClaw restarts, after "OpenClaw is restarting to apply …" (section 7). */
export function restartingSentence(version: string | null | undefined): string {
  if (openClawAtLeast(version, 2026, 11, 10))
    return "Conversations pick up where they left off; tasks a bot started stop and may need starting again.";
  if (openClawAtLeast(version, 2026, 10, 6))
    return "It restarts once its bots finish what they're doing, which can take up to 5 minutes.";
  return "Work running now may be interrupted.";
}

/** How long Clawtrate waits for OpenClaw to come back and apply a restart change (section 7). */
export function restartWaitMs(version: string | null | undefined): number {
  // 2026.10.6 drains running work for up to 5 minutes, then starts: a minute more for that.
  return openClawAtLeast(version, 2026, 10, 6) && !openClawAtLeast(version, 2026, 11, 10)
    ? 360_000
    : 60_000;
}

/** A setting's value at `path` in a config object. */
export function valueAt(config: unknown, path: string): ReadValue {
  let node: unknown = config;
  for (const key of path.split(".")) {
    const record = asRecord(node);
    if (!record || Array.isArray(node) || !Object.hasOwn(record, key))
      return { value: null, set: false };
    node = record[key];
  }
  return node === undefined
    ? { value: null, set: false }
    : { value: node as SettingValue, set: true };
}

/** Whether two values are the same JSON. An unset setting matches only a removal. */
export function sameValue(a: ReadValue, b: ReadValue): boolean {
  if (!a.set || !b.set) return a.set === b.set || (a.value === null && b.value === null);
  return sameJson(a.value, b.value);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((each, i) => sameJson(each, b[i]))
    );
  const left = asRecord(a);
  const right = asRecord(b);
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

/** Whether a value carries the redaction marker anywhere: it holds a secret. */
export function holdsSecret(value: unknown): boolean {
  if (value === REDACTED_SECRET) return true;
  if (Array.isArray(value)) return value.some(holdsSecret);
  const record = asRecord(value);
  return record !== null && Object.values(record).some(holdsSecret);
}

/** A config key Clawtrate writes: dotted, no empty part, no part that reaches a prototype. */
export function settingPathProblem(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_SETTING_PATH_CHARS)
    return "That isn't a setting Clawtrate can change.";
  const parts = path.split(".");
  if (
    parts.some(
      (part) =>
        part === "" || part === "__proto__" || part === "constructor" || part === "prototype",
    )
  )
    return "That isn't a setting Clawtrate can change.";
  return null;
}

/**
 * The merge patch that makes `path` hold `next` where it holds `current` now: an object is
 * written key by key, with `null` for each key it no longer has, so nothing another key held
 * survives by merging; an array is written whole and named in `replacePaths`.
 */
export function patchFor(
  path: string,
  current: ReadValue,
  next: SettingValue,
): { patch: RawRecord; replacePaths: string[] } {
  const replacePaths: string[] = [];
  const shape = (at: string, was: unknown, value: SettingValue): SettingValue => {
    if (Array.isArray(value)) {
      replacePaths.push(at);
      return value;
    }
    const record = asRecord(value);
    if (!record) return value;
    const before = asRecord(was) && !Array.isArray(was) ? asRecord(was)! : null;
    const out: Record<string, SettingValue> = {};
    // A key the value no longer has is removed: a merge would keep it.
    if (before)
      for (const key of Object.keys(before)) if (!Object.hasOwn(record, key)) out[key] = null;
    for (const [key, each] of Object.entries(record))
      out[key] = shape(`${at}.${key}`, before?.[key], each as SettingValue);
    // An object replacing a scalar or a list: the merge treats the old value as nothing.
    return out;
  };
  const value = shape(path, current.set ? current.value : undefined, next);
  const parts = path.split(".");
  let patch: RawRecord = { [parts.at(-1)!]: value };
  for (const key of parts.slice(0, -1).reverse()) patch = { [key]: patch };
  return { patch, replacePaths };
}

function mergePatches(a: RawRecord, b: RawRecord): RawRecord {
  const out: RawRecord = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const left = asRecord(out[key]);
    const right = asRecord(value);
    out[key] =
      left && right && !Array.isArray(out[key]) && !Array.isArray(value)
        ? mergePatches(left, right)
        : value;
  }
  return out;
}

/** The waiting edits, less those a write sent as they stand: one edited since stays. */
function withoutWritten(
  staged: StagedSetting[],
  written: ReadonlyArray<{ path: string; value: SettingValue }>,
): StagedSetting[] {
  return staged.filter(
    (each) => !written.some((edit) => edit.path === each.path && sameJson(edit.value, each.value)),
  );
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Refusals that establish nothing was written. */
const CERTAIN = new Set([
  "INVALID_REQUEST",
  "INVALID_PARAMS",
  "BAD_REQUEST",
  "FORBIDDEN",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
]);

function certainRefusal(error: unknown): boolean {
  return (
    (error instanceof GatewayProtocolRequestError && CERTAIN.has(error.code)) ||
    (error instanceof Error && error.name === "NotSentError")
  );
}

/** The gateway's `details.issues[]`, each with the path it names. */
function issuesOf(error: unknown): Array<{ path: string; message: string }> {
  if (!(error instanceof GatewayProtocolRequestError)) return [];
  const issues = asRecord(error.details)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((each) => {
    const issue = asRecord(each);
    return issue && typeof issue.message === "string"
      ? [{ path: typeof issue.path === "string" ? issue.path : "", message: issue.message }]
      : [];
  });
}

/** Thrown when a change waits on the person: nothing was written. */
export const SINCE_CHANGED =
  "Changed on another device since you started. Choose which value to keep, then save.";
/** Nothing reached OpenClaw. */
export const SETTINGS_NOT_SENT = "Nothing reached OpenClaw, so nothing changed. Try again.";
const SECRET_REFUSED = "A setting that holds a secret can't be changed here.";
const NOT_ADMIN = "Changing OpenClaw's settings needs admin access.";

export class GatewaySettingsEngine {
  /** Bumped when another gateway is here: a write under way publishes nothing more. */
  private resets = 0;
  /** Set while a write is under way; one at a time. */
  private writing = false;

  private readonly ctx: GatewaySettingsContext;

  constructor(ctx: GatewaySettingsContext) {
    this.ctx = ctx;
  }

  private requireAdmin(): void {
    if (!this.ctx.connected()) throw new Error("Not connected to the gateway.");
    if (!this.ctx.admin()) throw new Error(NOT_ADMIN);
  }

  /** A fresh `config.get`, refused unless it carries a revision to save against. */
  private async read(): Promise<RawRecord & { config: RawRecord; hash: string }> {
    const read = asRecord(await this.ctx.request("config.get", {}));
    if (
      !read ||
      read.valid === false ||
      !asRecord(read.config) ||
      typeof read.hash !== "string" ||
      !read.hash
    )
      throw new Error("OpenClaw didn't provide a configuration revision to save against.");
    return read as RawRecord & { config: RawRecord; hash: string };
  }

  /** The setting's hint and how a change to it applies (`config.schema.lookup`). */
  private async lookup(
    path: string,
  ): Promise<{ kind: string | null; label: string | null; sensitive: boolean }> {
    const answer = await this.ctx
      .request("config.schema.lookup", { path })
      .then(asRecord, () => null);
    const hint = asRecord(answer?.hint);
    const kind = typeof answer?.reloadKind === "string" ? answer.reloadKind : null;
    const label = typeof hint?.label === "string" && hint.label.trim() ? hint.label.trim() : null;
    return { kind, label, sensitive: hint?.sensitive === true };
  }

  /**
   * One edit from a control. A setting that applies at once is written now, on its own; one that
   * restarts OpenClaw (or whose reload kind can't be read, or any while reload is off) waits in
   * the foot with its baseline. An edit back to its baseline takes it out of the foot.
   */
  async change(
    path: string,
    value: SettingValue,
    label?: string | null,
    beforeSend?: (sent: boolean) => void,
  ): Promise<SettingChange> {
    this.requireAdmin();
    const problem = settingPathProblem(path);
    if (problem) throw new Error(problem);
    if (JSON.stringify(value).length > MAX_SETTING_VALUE_CHARS)
      throw new Error("That value is longer than Clawtrate can save here.");
    if (holdsSecret(value)) throw new Error(SECRET_REFUSED);
    if (this.writing || this.saveUnderWay())
      throw new Error("A save is under way. Try again when it has ended.");
    const gatewayId = this.ctx.gatewayNow();
    const resets = this.resets;
    beforeSend?.(false);
    const [read, hint] = await Promise.all([this.read(), this.lookup(path)]);
    beforeSend?.(false);
    if (this.resets !== resets || this.ctx.gatewayNow() !== gatewayId)
      throw new Error("The connection changed before saving.");
    const current = valueAt(read.config, path);
    if (hint.sensitive || holdsSecret(current.value)) throw new Error(SECRET_REFUSED);
    const name = cut(
      label?.trim() || hint.label || path.split(".").at(-1)!,
      MAX_SETTING_LABEL_CHARS,
    );
    const reloadOff = asRecord(asRecord(read.config.gateway)?.reload)?.mode === "off";
    const restart = reloadOff || (hint.kind !== "hot" && hint.kind !== "none");
    const staged = this.ctx.get().staged;
    if (!restart) {
      await this.write([{ path, label: name, value }], read, false, beforeSend);
      return "applied";
    }
    const earlier = staged.find((each) => each.path === path);
    const baseline = earlier?.baseline ?? current;
    const back = sameValue({ value, set: value !== null }, baseline);
    if (!earlier && back) return "unstaged";
    if (!earlier && staged.length >= MAX_STAGED_SETTINGS)
      throw new Error(`At most ${MAX_STAGED_SETTINGS} changes can wait for one save.`);
    this.ctx.update((state) => {
      const rest = state.staged.filter((each) => each.path !== path);
      return {
        ...state,
        gatewayId,
        staged: back ? rest : [...rest, { path, label: name, value, baseline }],
        // A new edit starts a new save: the last one's line has said what it had to.
        save: state.save && !this.saveUnderWay() ? null : state.save,
      };
    });
    return back ? "unstaged" : "staged";
  }

  /** Every staged edit is set aside; nothing is written. */
  discard(): void {
    if (this.saveUnderWay()) throw new Error("A save is under way. Try again when it has ended.");
    this.ctx.update((state) => ({ ...state, staged: [] }));
  }

  /**
   * A staged setting another device changed since: `mine` keeps the person's value, now against
   * what is there; `theirs` drops the edit, leaving the other device's value.
   */
  settle(path: string, keep: "mine" | "theirs"): void {
    const edit = this.ctx.get().staged.find((each) => each.path === path);
    if (!edit?.since) throw new Error("That change has nothing to settle.");
    const since = edit.since;
    this.ctx.update((state) => ({
      ...state,
      staged:
        keep === "theirs"
          ? state.staged.filter((each) => each.path !== path)
          : state.staged.map((each) => {
              if (each.path !== path) return each;
              const { since: _, ...rest } = each;
              return { ...rest, baseline: since };
            }),
    }));
  }

  /** Save and restart: every staged edit, in one write, unless another device changed one since. */
  async save(beforeSend?: (sent: boolean) => void): Promise<void> {
    this.requireAdmin();
    if (this.writing || this.saveUnderWay())
      throw new Error("A save is under way. Try again when it has ended.");
    const staged = this.ctx.get().staged;
    if (staged.length === 0) throw new Error("Nothing to save.");
    if (staged.some((each) => each.since)) throw new Error(SINCE_CHANGED);
    if (this.ctx.get().gatewayId !== null && this.ctx.gatewayNow() !== this.ctx.get().gatewayId)
      throw new Error("These changes were made on another gateway.");
    const resets = this.resets;
    beforeSend?.(false);
    const read = await this.read();
    beforeSend?.(false);
    if (this.resets !== resets) throw new Error("The connection changed before saving.");
    // Each staged setting must still hold the value the person started from (section 5).
    const moved = staged.flatMap((each) => {
      const now = valueAt(read.config, each.path);
      return sameValue(now, each.baseline) ? [] : [{ path: each.path, now }];
    });
    if (moved.length > 0) {
      this.ctx.update((state) => ({
        ...state,
        staged: state.staged.map((each) => {
          const found = moved.find((m) => m.path === each.path);
          return found ? { ...each, since: found.now } : each;
        }),
      }));
      throw new Error(SINCE_CHANGED);
    }
    if (staged.some((each) => holdsSecret(valueAt(read.config, each.path).value)))
      throw new Error(SECRET_REFUSED);
    await this.write(
      staged.map(({ path, label, value }) => ({ path, label, value })),
      read,
      true,
      beforeSend,
    );
  }

  private saveUnderWay(): boolean {
    const status = this.ctx.get().save?.status;
    return status === "saving" || status === "restarting";
  }

  /** One `config.patch` of `edits` against `read`, then the read-back. Never sent twice. */
  private async write(
    edits: SettingsSave["written"],
    read: RawRecord & { config: RawRecord; hash: string },
    restart: boolean,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    const ctx = this.ctx;
    const resets = this.resets;
    const gatewayId = ctx.gatewayNow();
    const retired = () => this.resets !== resets;
    let patch: RawRecord = {};
    const replacePaths: string[] = [];
    for (const edit of edits) {
      const made = patchFor(edit.path, valueAt(read.config, edit.path), edit.value);
      patch = mergePatches(patch, made.patch);
      replacePaths.push(...made.replacePaths);
    }
    const save: SettingsSave = {
      id: ctx.randomId(),
      status: "saving",
      written: edits,
      restart,
      current: [],
      error: null,
      at: ctx.now(),
      gatewayId,
    };
    this.writing = true;
    let acknowledged = false;
    let reply: RawRecord | null = null;
    try {
      ctx.update((state) => ({ ...state, save }));
      try {
        beforeSend?.(false);
      } catch (error) {
        ctx.update((state) => ({ ...state, save: null }));
        throw error;
      }
      try {
        reply = asRecord(
          await ctx.request("config.patch", {
            raw: JSON.stringify(patch),
            baseHash: read.hash,
            ...(replacePaths.length > 0 ? { replacePaths } : {}),
          }),
        );
        acknowledged = true;
      } catch (error) {
        if (!certainRefusal(error)) {
          // The answer was lost: the write may have landed. It is read back, never sent again.
          ctx.update((state) => ({ ...state, staged: withoutWritten(state.staged, edits) }));
        } else {
          if (retired()) throw error;
          const said = errorText(error);
          const stale = /changed since last load|config changed/i.test(said);
          const issues = issuesOf(error);
          const unsent = error instanceof Error && error.name === "NotSentError";
          const issueFor = (path: string) =>
            issues.find((issue) => issue.path === path || issue.path.startsWith(`${path}.`))
              ?.message;
          const placed = issues.some((issue) =>
            edits.some((edit) => issueFor(edit.path) === issue.message),
          );
          ctx.update((state) => ({
            ...state,
            staged: state.staged.map((each) => {
              const issue = issueFor(each.path);
              const { issue: _, ...rest } = each;
              return issue
                ? { ...rest, issue: cut(ctx.scrub(issue), MAX_SETTING_ISSUE_CHARS) }
                : rest;
            }),
            save: {
              ...save,
              status: "failed",
              error: unsent
                ? SETTINGS_NOT_SENT
                : stale
                  ? "Changed on another device while saving. Nothing was changed."
                  : placed
                    ? "OpenClaw refused this change. Nothing was changed."
                    : cut(ctx.scrub(said), MAX_SETTING_ISSUE_CHARS),
              at: ctx.now(),
            },
          }));
          throw error;
        }
      }
      if (retired()) return;
      const requiresRestart = asRecord(
        asRecord(asRecord(reply?.sentinel)?.payload)?.stats,
      )?.requiresRestart;
      const restarting =
        acknowledged &&
        reply?.noop !== true &&
        (requiresRestart === true || (requiresRestart === undefined && restart));
      ctx.update((state) => ({
        ...state,
        // What was sent is no longer waiting; an edit made while it was sent keeps waiting.
        staged: withoutWritten(state.staged, edits),
        save: {
          ...save,
          status: restarting ? "restarting" : "saving",
          restart: restarting || (!acknowledged && restart),
          at: ctx.now(),
        },
      }));
      await this.readBack(
        save.id,
        edits,
        read.configRevisionHash,
        acknowledged,
        reply?.noop === true,
        restarting || (!acknowledged && restart),
        retired,
      );
    } finally {
      this.writing = false;
    }
  }

  /** Read back on the same gateway until it applied what this device wrote, or the wait ends. */
  private async readBack(
    id: string,
    edits: SettingsSave["written"],
    revisionBefore: unknown,
    acknowledged: boolean,
    noop: boolean,
    restart: boolean,
    retired: () => boolean,
  ): Promise<void> {
    const ctx = this.ctx;
    const gatewayId = ctx.get().save?.gatewayId ?? null;
    const named = () => gatewayId === null || ctx.gatewayNow() === gatewayId;
    const waitMs =
      ctx.waits?.()?.restartMs ?? (restart ? restartWaitMs(ctx.serverVersion()) : 20_000);
    const started = ctx.now();
    let goneAt: number | null = null;
    let lastRead: { status: "notApplied"; at: number } | null = null;
    const pause = () =>
      new Promise<void>((done) =>
        setTimeout(done, ctx.waits?.()?.pauseMs ?? (restart ? 500 : 200)),
      );
    const finish = (change: Partial<SettingsSave>) =>
      ctx.update((state) =>
        state.save?.id === id
          ? { ...state, save: { ...state.save, ...change, at: ctx.now() } }
          : state,
      );
    for (let reads = 0; reads < 2_000; reads += 1) {
      if (retired()) return;
      if (ctx.now() - (goneAt ?? started) > waitMs) break;
      if (!ctx.connected() || !named()) {
        goneAt ??= ctx.now();
        lastRead = null;
        await pause();
        continue;
      }
      const epoch = ctx.socketEpoch();
      const read = await ctx.request("config.get", {}).then(asRecord, () => null);
      if (retired()) return;
      const config = asRecord(read?.config);
      if (
        read &&
        config &&
        read.valid !== false &&
        ctx.connected() &&
        named() &&
        epoch === ctx.socketEpoch()
      ) {
        const revision = read.configRevisionHash;
        const reported = typeof revision === "string";
        const applied = !reported || read.appliedConfigHash === revision;
        const mismatched = edits.filter(
          (edit) =>
            !sameValue(valueAt(config, edit.path), { value: edit.value, set: edit.value !== null }),
        );
        const settled =
          !reported || revision !== revisionBefore || (noop && mismatched.length === 0);
        if (settled && !applied && mismatched.length === 0)
          lastRead = { status: "notApplied", at: ctx.now() };
        if (settled && applied && (acknowledged || mismatched.length === 0)) {
          if (mismatched.length === 0) finish({ status: "saved" });
          else
            finish({
              status: "changedSince",
              current: mismatched.map((edit) => ({
                path: edit.path,
                label: edit.label,
                ...valueAt(config, edit.path),
              })),
            });
          return;
        }
      }
      await pause();
    }
    if (retired()) return;
    if (lastRead && ctx.connected() && named()) finish({ status: "notApplied" });
    else finish({ status: ctx.connected() && named() ? "unconfirmed" : "unreachable" });
  }

  /**
   * The connection is back. A save whose read-back ended without reaching OpenClaw is read once
   * more, so its line says what OpenClaw holds now (section 7); nothing is written again.
   */
  onHello(): void {
    const save = this.ctx.get().save;
    if (save?.status !== "unreachable" || this.writing) return;
    const resets = this.resets;
    this.writing = true;
    void this.readBack(
      save.id,
      save.written,
      undefined,
      false,
      false,
      false,
      () => this.resets !== resets,
    )
      .catch(() => undefined)
      .finally(() => {
        if (this.resets === resets) this.writing = false;
      });
  }

  /** Another gateway is here: nothing staged or under way belongs to it. */
  reset(): void {
    this.resets += 1;
    this.writing = false;
    this.ctx.update(() => initialGatewaySettings);
  }

  /** The connection named its gateway: edits made on another are let go. */
  onGateway(id: string): void {
    const state = this.ctx.get();
    if (state.gatewayId !== null && state.gatewayId !== id) this.reset();
  }
}
