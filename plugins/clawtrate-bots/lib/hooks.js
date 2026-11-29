// before_tool_call for every bot the plugin serves: it records the call's run
// (lib/runs.js), decides the call's hold (lib/holds.js), and refuses a held
// call whenever it can't decide it. Both OpenClaw versions also block a call
// when this hook throws or takes 15 seconds (their global hook runner runs
// before_tool_call fail-closed); the hook doesn't rely on that.

import { createHash } from "node:crypto";
import { canonical } from "./canonical.js";
import { SAID, decide, describeHolds, holdOf } from "./holds.js";
import { botOfKey, readFirst } from "./params.js";
import { createRuns, reachOf } from "./runs.js";

/** Routines the plugin knows, newest last: what the gateway reported, and its own full copy. */
export const DEFINITIONS_MAX = 512;
/** A routine that ended itself is kept this long, at most this many, oldest first out. */
export const ENDED = Object.freeze({
  namespace: "routines-ended",
  maxEntries: 256,
  overflowPolicy: "evict-oldest",
  defaultTtlMs: 90 * 24 * 60 * 60 * 1000,
});
export const DEFINITION_MAX_BYTES = 64 * 1024;
/** What the gateway's cron_changed report of a routine leaves out. */
export const NOT_REPORTED = Object.freeze([
  "delivery",
  "sessionKey",
  "deleteAfterRun",
  "failureAlert",
]);
/**
 * Notes a bot wrote itself, through a held and journaled write: per notes
 * (`check-in:<bot>`, `routine:<job>`), who wrote them last, their hash and, for
 * a routine's, the revision the gateway gave that write; and one journal entry
 * per write with the notes before and after (design 3.2, 9).
 */
export const NOTES = Object.freeze({
  namespace: "notes-written",
  maxEntries: 512,
  overflowPolicy: "evict-oldest",
  defaultTtlMs: 365 * 24 * 60 * 60 * 1000,
});
/** The notes as their hash compares them: the gateway shows them trimmed. */
export const notesHash = (text) =>
  createHash("sha256")
    .update(String(text ?? "").trim())
    .digest("hex");
/**
 * A check-in's notes as the run's own prompt shows them: 2026.10.6 appends
 * them last, after "Heartbeat monitor scratch:" (dist/heartbeat-runner-run-PCcyazhe.mjs,
 * `appendHeartbeatScratch`), and leaves them out when there are none. With the
 * heading there more than once, where the gateway's starts isn't known: the
 * notes aren't seen (null), so a write over them is refused.
 */
const CHECK_IN_MARKER = "\n\nHeartbeat monitor scratch:\n";
export function checkInNotesOf(prompt) {
  const text = String(prompt);
  const at = text.lastIndexOf(CHECK_IN_MARKER);
  if (at === -1) return "";
  if (text.indexOf(CHECK_IN_MARKER) !== at) return null;
  return text.slice(at + CHECK_IN_MARKER.length).trim();
}
/** Removals let through and waiting for their result, at most this many. */
const ENDING_MAX = 64;
const DEFINITIONS_KEY = Symbol.for("clawtrate-bots.definitions.v1");
const SCHEDULER = new Set(["automations", "cron"]);

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** As JSON: the gateway's report leaves absent fields undefined, which the store refuses. */
const asJson = (v) => JSON.parse(JSON.stringify(v));
const jobIdOf = (params) => {
  try {
    return readFirst(params, ["jobId", "id"]);
  } catch {
    return undefined;
  }
};

/** The routine a scheduler `add` made, from its result's details or JSON text. */
export function addedId(result) {
  const pick = (v) =>
    isRecord(v) ? (typeof v.id === "string" ? v.id : isRecord(v.job) ? v.job.id : null) : null;
  const direct = pick(result?.details);
  if (typeof direct === "string") return direct;
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    try {
      const found = pick(JSON.parse(String(block?.text ?? "")));
      if (typeof found === "string") return found;
    } catch {
      // not JSON
    }
  }
  return null;
}

/**
 * The routine a scheduler `add` saves from its `job`: its `data`, else its
 * nested `job`, else the `job` itself, as the tool reads it on both versions
 * (2026.10.6 dist/cron-tool-B3cH3Sr5.mjs:322-323, `canonicalizeCronToolObject`;
 * 2026.11.10 dist/cron-tool-creator-cap-DfAgOD5V.mjs, the same).
 */
const savedJobOf = (job) => (isRecord(job.data) ? job.data : isRecord(job.job) ? job.job : job);

/** A tool result's JSON: its details, else its first text block parsed. */
function resultJson(result) {
  if (isRecord(result?.details) && Object.keys(result.details).length > 0) return result.details;
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    try {
      return JSON.parse(String(block?.text ?? ""));
    } catch {
      // not JSON
    }
  }
  return null;
}

/**
 * The gateway's bots, as it lists them (2026.10.6 dist/agent-roster-CIplRONg.mjs:48-76,
 * `listAgentIds`; 2026.11.10 dist/agent-roster-Cq57wKEj.mjs, the same): the
 * entries of `agents.entries` when that key is set, else of `agents.list`, and
 * with neither key the implicit default bot, `main`.
 */
export function rosterIds(cfg) {
  const agents = isRecord(cfg?.agents) ? cfg.agents : {};
  if (Object.hasOwn(agents, "entries") && agents.entries !== undefined)
    return isRecord(agents.entries)
      ? Object.keys(agents.entries).filter((id) => isRecord(agents.entries[id]))
      : [];
  if (Object.hasOwn(agents, "list") && agents.list !== undefined)
    return Array.isArray(agents.list) ? agents.list.filter(isRecord).map((a) => a.id) : [];
  return ["main"];
}

/** A removal or notes write waiting for its result, by its run and call: two runs can reuse a call id. */
const endingKey = (run, callId) => `${run?.runId ?? ""}\0${callId}`;

/** The tool and scheduler action of a call, so a result is matched to the call it answers. */
const callOf = (event) => ({
  tool: String(event?.toolName ?? "").toLowerCase(),
  action: String(event?.params?.action ?? "").toLowerCase(),
});

/** Whether a scheduler call's result says it failed. */
const failedResult = (event) =>
  Boolean(event?.error) ||
  event?.result?.details?.ok === false ||
  event?.result?.details?.removed === false;

export function createHooks(api, options = {}) {
  const slots = options.slots ?? globalThis;
  slots[DEFINITIONS_KEY] ??= { definitions: new Map(), ending: new Map(), noting: new Map() };
  slots[DEFINITIONS_KEY].noting ??= new Map();
  slots[DEFINITIONS_KEY].proposed ??= new Map();
  slots[DEFINITIONS_KEY].settling ??= new Map();
  const { definitions, ending, noting, proposed, settling } = slots[DEFINITIONS_KEY];
  const ended = options.ended ?? api.runtime?.state?.openKeyedStore?.(ENDED);
  const notesStore = options.notes ?? api.runtime?.state?.openKeyedStore?.(NOTES);
  const now = options.now ?? Date.now;
  const config = () => options.config?.() ?? api.runtime?.config?.current?.() ?? {};

  function know(id, change) {
    const known = definitions.get(id) ?? {};
    definitions.delete(id);
    definitions.set(id, { ...known, ...change });
    while (definitions.size > DEFINITIONS_MAX) definitions.delete(definitions.keys().next().value);
  }

  /**
   * A routine changed after its self-removal was admitted: the plugin's copy is
   * no longer the routine the call removes, so its entry isn't complete. It
   * keeps the copy checked at admission, less what the gateway doesn't report.
   * A report from the removal's own run (`runId`) isn't a change by anyone else.
   */
  function changedWhileEnding(id, runId) {
    for (const pending of ending.values()) {
      if (pending.jobId !== id || !pending.complete) continue;
      if (typeof runId === "string" && runId === pending.runId) continue;
      pending.complete = false;
      pending.definition = Object.fromEntries(
        Object.entries(pending.definition).filter(([key]) => !NOT_REPORTED.includes(key)),
      );
    }
  }

  /**
   * A routine that ended itself, journaled once its removal succeeded: the
   * plugin's own full copy when it has one (then Undo can make it again),
   * else what the gateway last reported, which leaves out NOT_REPORTED.
   */
  async function settleEnd(pending) {
    const { definition, complete } = pending;
    await ended?.registerIfAbsent(`${pending.jobId}:${pending.runId}`, {
      jobId: pending.jobId,
      agentId: pending.agentId,
      runId: pending.runId,
      definition,
      complete,
      notReported: complete ? [] : NOT_REPORTED,
      at: now(),
    });
  }

  /**
   * A notes write let through, journaled once it is seen to have happened, and
   * its writer kept: with the revision the gateway gave it, for a routine's.
   */
  async function settleNotes(pending, revision = null) {
    const at = now();
    const entry = { ...pending, nextHash: notesHash(pending.next), revision, at };
    await notesStore?.register(
      `journal:${pending.scope}:${String(at).padStart(16, "0")}:${pending.runId}`,
      entry,
    );
    await notesStore?.register(`owner:${pending.scope}`, {
      agentId: pending.agentId,
      nextHash: entry.nextHash,
      revision,
      at,
    });
  }

  /**
   * A check-in's accepted proposal, settled only when a later check-in's prompt
   * shows the notes holding it: 2026.10.6's heartbeat runner saves them after
   * the tool accepted them (dist/heartbeat-runner-run-PCcyazhe.mjs:702-716), and
   * a save that lost a revision race or failed leaves the journal and the owner
   * record as they were. Until then the proposal is pending.
   */
  function sawCheckInNotes(run, prompt) {
    const scope = `check-in:${String(run?.agentId ?? "").toLowerCase()}`;
    const wrote = proposed.get(scope);
    if (!wrote) return;
    proposed.delete(scope);
    // Notes that hold the heading themselves end the prompt with the heading
    // and the whole proposal, whichever heading checkInNotesOf found.
    const shown =
      (typeof run.checkInNotes === "string" &&
        notesHash(run.checkInNotes) === notesHash(wrote.next)) ||
      String(prompt ?? "")
        .trimEnd()
        .endsWith(CHECK_IN_MARKER + String(wrote.next ?? "").trim());
    if (!shown) return;
    const done = settleNotes(wrote)
      .catch(() => {})
      .finally(() => {
        if (settling.get(scope) === done) settling.delete(scope);
      });
    settling.set(scope, done);
  }

  /** What a notes write would replace, and whether this bot wrote it: see holds.js "notes". */
  async function notesContext(event, run, caller) {
    const name = String(event?.toolName ?? "").toLowerCase();
    let scope;
    let current;
    if (name === "heartbeat_respond") {
      scope = caller ? `check-in:${caller}` : null;
      current = run?.checkInNotes;
      // The proposal this prompt showed saved, settled first.
      if (scope) await settling.get(scope);
    } else {
      // 2026.11.10's scratch_set needs the revision its run's scratch_get read.
      const job = run?.jobId ?? null;
      scope = job ? `routine:${job}` : null;
      const seen = run?.routineNotes;
      const expected = event?.params?.expectedRevision ?? event?.params?.expected_revision;
      if (seen && seen.jobId === job && seen.revision === expected) current = seen.content;
    }
    if (!scope || typeof current !== "string") return { scope, current: undefined };
    if (current.trim() === "") return { scope, current, owned: false };
    const owner = await notesStore?.lookup(`owner:${scope}`);
    // A routine's notes are the bot's only at the revision its own write made:
    // a person's edit moves the revision, whatever text it leaves. A check-in's
    // prompt shows no revision (2026.10.6), so its notes are compared by text.
    const same =
      name === "heartbeat_respond"
        ? owner?.nextHash === notesHash(current)
        : typeof owner?.revision === "number" && owner.revision === run?.routineNotes?.revision;
    return { scope, current, owned: owner?.agentId === caller && same };
  }

  async function afterToolCall(event, _ctx, run) {
    const name = String(event?.toolName ?? "");
    const callId = String(event?.toolCallId ?? "");
    const failed = failedResult(event);
    const notingKey = endingKey(run, callId);
    const admitted = noting.get(notingKey);
    // A result from another tool than the notes write admitted leaves that write pending.
    const { tool, action: called } = callOf(event);
    const wrote = admitted?.tool === tool && admitted.action === called ? admitted : null;
    if (wrote) {
      noting.delete(notingKey);
      if (failed) {
        // not written
      } else if (wrote.scope.startsWith("check-in:")) {
        // Accepted, not yet saved: pending until a check-in's prompt shows it.
        proposed.delete(wrote.scope);
        proposed.set(wrote.scope, wrote);
        while (proposed.size > ENDING_MAX) proposed.delete(proposed.keys().next().value);
      } else {
        // 2026.11.10's scratch_set answers with the revision it wrote
        // (dist/cron-8fPzZKdn.mjs:37, `cron.scratch.set`), or ok: false.
        const read = resultJson(event.result);
        if (read?.ok === true && typeof read.currentRevision === "number")
          await settleNotes(wrote, read.currentRevision);
      }
    }
    if (!SCHEDULER.has(name)) return;
    const action = String(event?.params?.action ?? "").toLowerCase();
    if (action === "scratch_get" && !failed && run && !run.lost) {
      // The routine's notes and their revision, as its own run read them.
      const read = resultJson(event.result);
      if (isRecord(read))
        run.routineNotes = {
          jobId: run.jobId ?? null,
          content: typeof read.scratch?.content === "string" ? read.scratch.content : "",
          revision: read.currentRevision,
        };
    }
    if (action === "add" && !failed) {
      // The plugin's own full copy of a routine made through a call it held.
      const id = addedId(event.result);
      const job = isRecord(event.params?.job) ? savedJobOf(event.params.job) : null;
      if (id && job) {
        const result = resultJson(event.result);
        const added = result?.job ?? result;
        // An edit can be reported before the add's tool result reaches this hook,
        // and in the add's own millisecond: then which came first isn't known.
        if (!(definitions.get(id)?.editedAt >= added?.updatedAtMs))
          know(id, { full: asJson({ ...job, id }) });
      }
    }
    if ((action === "update" || action === "bind") && !failed) {
      // A change it didn't copy: its own copy is no longer the whole routine.
      const id = jobIdOf(event.params);
      if (id) {
        know(id, { full: undefined });
        changedWhileEnding(id);
      }
    }
    const key = endingKey(run, callId);
    const pending = ending.get(key);
    if (pending) {
      ending.delete(key);
      // Only this call's own answer says it removed the routine: both versions
      // answer `removed: true` only when this call removed it, and "not found"
      // when it was already gone (2026.10.6 dist/cron-DuUhgXqx.mjs:1805-1810,
      // `cron.remove`; 2026.11.10 dist/cron-8fPzZKdn.mjs, the same). A result
      // naming another routine than the one admitted writes nothing.
      const same = action === "remove" && jobIdOf(event.params) === pending.jobId;
      if (same && !failed && resultJson(event.result)?.removed === true) await settleEnd(pending);
    }
  }

  const runs = createRuns(api, {
    ...options,
    describeHolds,
    afterToolCall,
    notesOf: checkInNotesOf,
    sawCheckInNotes,
  });

  api.on("cron_changed", async (event) => {
    const id = typeof event?.jobId === "string" ? event.jobId : null;
    if (!id) return;
    if (event.action === "removed") {
      // The report doesn't say who removed it, so a self-removal let through
      // stays pending until its own call answers.
      definitions.delete(id);
      return;
    }
    if (!isRecord(event.job)) return;
    const { state: _state, ...job } = event.job;
    const reported = asJson(job);
    const known = definitions.get(id);
    const { updatedAtMs, ...fields } = reported;
    const { updatedAtMs: previousAt, ...previousFields } = known?.reported ?? {};
    const edited = event.action === "updated";
    const editedAt =
      edited && typeof updatedAtMs === "number"
        ? Math.max(known?.editedAt ?? 0, updatedAtMs)
        : known?.editedAt;
    if (previousAt > updatedAtMs) {
      // A late edit can still have changed fields missing from a newer report.
      if (edited) {
        know(id, { editedAt, full: undefined });
        changedWhileEnding(id, event.runId);
      }
      return;
    }
    // Ordinary runs also move the timestamp. Only an update can use the
    // timestamp alone as evidence of a change to an unreported field. With no
    // earlier report to compare (never seen, or let go), any report but the
    // add's may be a change: a pending removal isn't complete after it.
    const changed =
      event.action !== "added" &&
      (!known?.reported ||
        (edited && previousAt !== updatedAtMs) ||
        canonical(previousFields) !== canonical(fields));
    // Any update report lets the full copy go: an edit to only NOT_REPORTED fields
    // shows as the same fields and possibly the same timestamp (see below). A
    // run's own reports ("finished") keep it when the fields match.
    const invalidatesFull = Boolean(known?.full) && (changed || edited);
    know(id, {
      reported,
      enabled: reported.enabled === true,
      editedAt,
      ...(invalidatesFull ? { full: undefined } : {}),
    });
    // A pending removal takes any update report as a change. The reports omit
    // NOT_REPORTED, so an edit to only those shows as the same fields, and the
    // timestamp can't be relied on to move: 2026.10.6 stamps the update's clock
    // (dist/service-Ct8asiQx.mjs:4466-4493, `finalizeUpdatedJob`), which two edits
    // in one millisecond share, and 2026.11.10's contract isn't shown. It costs
    // only the entry's completeness.
    if (changed || edited) changedWhileEnding(id, event.runId);
  });

  // A routine that ended itself, as journaled: what step 3's line and Undo read.
  api.registerGatewayMethod?.(
    "clawtrate-bots.routines.ended",
    async (opts) => {
      const jobId = typeof opts.params?.jobId === "string" ? opts.params.jobId : "";
      // Its entries' keys are `<jobId>:<runId>`, and ";" sorts right after ":".
      const rows =
        jobId && ended
          ? await ended.entriesInKeyRange({
              keyStartInclusive: `${jobId}:`,
              keyEndExclusive: `${jobId};`,
              limit: 16,
            })
          : [];
      const found = rows.filter((row) => row.value?.jobId === jobId).at(-1)?.value ?? null;
      opts.respond(true, { jobId, entry: found });
    },
    { scope: "operator.read" },
  );

  const sessionsOf = (agentId) =>
    options.sessions?.(agentId) ??
    api.runtime?.agent?.session?.listSessionEntries?.({
      agentId,
      readOnly: true,
      includeParticipants: false,
    }) ??
    [];

  /**
   * The bot a label with no agentId reaches, as the gateway resolves it: the one
   * session among every bot's whose label is exactly that, trimmed; null when
   * none or several have it (the gateway refuses either), so it is held.
   */
  function labelBot(cfg, label) {
    const want = String(label).trim();
    const ids = new Set(rosterIds(cfg));
    const keys = new Set();
    for (const id of ids) {
      if (typeof id !== "string" || !id) continue;
      for (const row of sessionsOf(id) ?? [])
        if (row?.entry?.label === want && typeof row.sessionKey === "string")
          keys.add(row.sessionKey);
    }
    return keys.size === 1 ? botOfKey([...keys][0]) : null;
  }

  /** Every bot's workspace, so a write to another bot's files is told from the caller's own. */
  function workspaces(cfg, caller, run) {
    if (options.workspaces) return options.workspaces(caller);
    const ids = new Set([
      ...Object.keys(cfg?.agents?.entries ?? {}),
      ...(Array.isArray(cfg?.agents?.list) ? cfg.agents.list.map((a) => a?.id) : []),
      caller,
    ]);
    const out = {};
    for (const id of ids) {
      if (typeof id !== "string" || !id) continue;
      try {
        const ws = api.runtime?.agent?.resolveAgentWorkspaceDir?.(cfg, id);
        if (typeof ws === "string" && ws) out[id.toLowerCase()] = ws;
      } catch {
        // unknown: that bot's files are told only by name
      }
    }
    if (caller && run?.workspaceDir) out[caller] = run.workspaceDir;
    return out;
  }

  api.on("before_tool_call", async (event, ctx) => {
    let run;
    let decision;
    try {
      const seen = runs.sawCall(event, ctx);
      run = seen.run;
      const caller = String(ctx?.agentId ?? run?.agentId ?? "").toLowerCase() || null;
      const cfg = config();
      decision = decide({
        event,
        origin: seen.origin,
        run,
        caller,
        reach: reachOf(cfg, caller),
        workspaces: workspaces(cfg, caller, run),
        // Whether a routine is on, as the gateway last reported it (cron_changed):
        // never the plugin's own copy, which an operator's change makes stale.
        enabled: (id) => definitions.get(id)?.enabled ?? null,
        requester: ctx?.requester,
        resolveLabel: (label) => labelBot(cfg, label),
        notes: holdOf(event, caller) === "notes" ? await notesContext(event, run, caller) : null,
      });
      if (decision.notesWrite) {
        noting.set(endingKey(run, String(event?.toolCallId ?? "")), {
          ...decision.notesWrite,
          ...callOf(event),
          agentId: caller,
          runId: run?.runId ?? null,
        });
        while (noting.size > ENDING_MAX) noting.delete(noting.keys().next().value);
      }
      if (decision.endsRoutine) {
        const known = definitions.get(decision.endsRoutine);
        const definition = known?.full ?? known?.reported ?? null;
        if (definition && Buffer.byteLength(JSON.stringify(definition)) > DEFINITION_MAX_BYTES) {
          decision = { block: true, reason: SAID.routineTooLarge };
        } else {
          ending.set(endingKey(run, String(event?.toolCallId ?? "")), {
            jobId: decision.endsRoutine,
            agentId: run?.agentId ?? caller,
            runId: run?.runId ?? null,
            definition,
            complete: known?.full != null,
          });
          while (ending.size > ENDING_MAX) ending.delete(ending.keys().next().value);
        }
      }
    } catch (error) {
      api.logger?.warn?.(
        `clawtrate-bots: couldn't check a ${event?.toolName} call: ${error?.message}`,
      );
      let held = true;
      try {
        held = holdOf(event, ctx?.agentId ?? null) !== null;
      } catch {
        // can't tell whether it is held: refuse
      }
      return held ? { block: true, blockReason: SAID.failed } : undefined;
    }
    runs.afterDecision(run, event, !decision.block, ctx);
    if (decision.block) return { block: true, blockReason: decision.reason };
    if (decision.approval)
      return {
        requireApproval: {
          ...decision.approval,
          severity: "warning",
          allowedDecisions: ["allow-once", "deny"],
        },
      };
    if (decision.params) return { params: decision.params };
    return undefined;
  });

  return { ...runs, definitions, ending, noting, proposed };
}
