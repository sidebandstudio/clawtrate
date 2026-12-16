// Where a task's work runs and what it did there (`machine.ts`): three facts
// kept apart, each node's record read now, and the task's browser use from its
// steps (docs/design/work-pane.md, sections 16 and 19).

import { describe, expect, it } from "vitest";
import {
  approvalTarget,
  browserFailure,
  browserUse,
  computerWorking,
  readMachine,
} from "../src/machine.ts";
import { newRun, type Run, type Step } from "../src/runs.ts";
import type { ApprovalCard } from "../src/approvals.ts";
import type { Transcript } from "../src/types.ts";

function step(id: string, toolName: string, at: number, extra: Partial<Step> = {}): Step {
  return {
    id: `tool:${id}`,
    kind: "tool",
    title: toolName,
    toolName,
    toolCallId: id,
    status: "done",
    startedAt: at,
    endedAt: at + 1000,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    ...extra,
  };
}

function transcript(key: string, runs: Run[], extra: Partial<Transcript> = {}) {
  return {
    sessionKey: key,
    runs,
    approvals: [] as ApprovalCard[],
    items: [],
    interSession: [],
    ...extra,
  } as unknown as Transcript;
}

const run = (id: string, steps: Step[], startedAt = 1000) => {
  const r = newRun(id, { state: "completed", origin: "history", bound: true }, startedAt);
  r.steps = steps;
  r.startedAt = startedAt;
  return r;
};

const exec = (
  host: string | null,
  nodeId: string | null,
  createdAt: number,
  status: ApprovalCard["status"],
) => ({ kind: "exec", status, createdAt, exec: { host, nodeId } }) as unknown as ApprovalCard;

describe("the machine (F-147, section 16)", () => {
  it("F-147: the approval target is the latest exec approval's proposal, with its time and status; none is Not reported", () => {
    expect(approvalTarget(transcript("agent:otto:t", []))).toBeNull();
    const t = transcript("agent:otto:t", [], {
      approvals: [exec("gateway", null, 100, "denied"), exec("node", "media-box", 200, "allowed")],
    });
    expect(approvalTarget(t)).toEqual({
      host: "node",
      nodeId: "media-box",
      requestedAt: 200,
      status: "allowed",
    });
  });

  it("F-147: the bot's setting as the gateway reads it: its own over every bot's; unset and auto are kept as not resolved, never as the gateway's machine", async () => {
    const read = (config: unknown) =>
      readMachine(
        async (method) => (method === "config.get" ? { config } : { nodes: [] }),
        "pip",
        [],
        1,
      ).then((facts) => facts.setting);
    // Nothing stored anywhere: not set, the gateway chooses for each command.
    expect(await read({})).toMatchObject({ host: null, nodeSelector: null });
    expect(await read({ tools: { exec: { host: "auto" } } })).toMatchObject({
      host: "auto",
      inherited: true,
    });
    // A node host with no node named stays that: no machine.
    expect(
      await read({ agents: { entries: { pip: { tools: { exec: { host: "node" } } } } } }),
    ).toMatchObject({ host: "node", nodeSelector: null, inherited: false });
    // Host and node are read apart, as the gateway reads them: the bot's node over every bot's.
    expect(
      await read({
        tools: { exec: { host: "gateway", node: "rack-1" } },
        agents: { entries: { pip: { tools: { exec: { node: "media-box" } } } } },
      }),
    ).toMatchObject({ host: "gateway", inherited: true, nodeSelector: "media-box" });
    // `agents.defaults` is not where the gateway reads it from.
    expect(
      await read({ agents: { defaults: { tools: { exec: { host: "gateway" } } } } }),
    ).toMatchObject({ host: null });
  });

  it("F-148 F-150: a node's record says Connected or Not connected with when it was last seen; a list that couldn't be read is unknown, never Not connected", async () => {
    const answers: Record<string, unknown> = {
      "config.get": {
        config: {
          agents: {
            entries: {
              otto: { tools: { exec: { host: "node", node: "media-box" } } },
              // A node with no host: not set to run there (the gateway chooses).
              pip: { tools: { exec: { node: "media-box" } } },
              juniper: { tools: { exec: { host: "node", node: "media-box" } } },
            },
          },
        },
      },
      "node.list": {
        nodes: [
          {
            nodeId: "media-box",
            displayName: "media-box",
            connected: false,
            lastSeenAtMs: 5_000,
            lastSeenReason: "while going to sleep",
            hostStats: {
              cpuCount: 4,
              loadAverage: [0.6, 0.5, 0.4],
              memoryTotalBytes: 8,
              memoryFreeBytes: 3,
              updatedAtMs: 4_000,
            },
          },
        ],
      },
      "computer.status": { configured: false, available: false },
    };
    const request = async (method: string) => answers[method];
    const facts = await readMachine(request, "otto", [], 10_000);
    expect(facts.setting).toMatchObject({
      host: "node",
      nodeSelector: "media-box",
      inherited: false,
    });
    expect(facts.nodes["media-box"]).toMatchObject({
      connected: false,
      lastSeenAtMs: 5_000,
      lastSeenReason: "while going to sleep",
      stats: { cpuCount: 4, loadAverage: 0.6, diskTotalBytes: null },
    });
    expect(facts.sharedWith).toEqual({ "media-box": ["juniper"] });
    expect(facts.desktop).toBeNull();

    const failing = async (method: string) => {
      if (method === "node.list") throw new Error("unavailable");
      return answers[method];
    };
    expect((await readMachine(failing, "otto", [], 10_000)).nodes["media-box"]).toBe("unknown");
    const unlisted = async (method: string) =>
      method === "node.list" ? { nodes: [] } : answers[method];
    expect((await readMachine(unlisted, "otto", [], 10_000)).nodes["media-box"]).toBe("not-listed");
  });

  it("F-148: a node is matched by its id first; a name is used only when no id matches and one node has it", async () => {
    const node = (nodeId: string, displayName: string, connected: boolean) => ({
      nodeId,
      displayName,
      connected,
    });
    const listing = (nodes: unknown[]) => async (method: string) =>
      method === "node.list" ? { nodes } : method === "config.get" ? { config: {} } : {};
    // An offline node named like the connected node's id comes first in the list.
    const named = await readMachine(
      listing([node("old-box", "media-box", false), node("media-box", "Media box", true)]),
      "otto",
      ["media-box"],
      10_000,
    );
    expect(named.nodes["media-box"]).toMatchObject({ nodeId: "media-box", connected: true });
    const byName = await readMachine(
      listing([node("n-1", "attic", true)]),
      "otto",
      ["attic"],
      10_000,
    );
    expect(byName.nodes["attic"]).toMatchObject({ nodeId: "n-1" });
    const shared = await readMachine(
      listing([node("n-1", "attic", true), node("n-2", "attic", false)]),
      "otto",
      ["attic"],
      10_000,
    );
    expect(shared.nodes["attic"]).toBe("not-listed");
  });

  it("F-150: the gateway's own desktop is read without preparing it, and named only when it is configured", async () => {
    const asked: unknown[] = [];
    const request = async (method: string, params: unknown) => {
      if (method === "computer.status") asked.push(params);
      return method === "computer.status"
        ? { configured: true, available: false, error: "no display" }
        : {};
    };
    const facts = await readMachine(request, "otto", [], 1);
    expect(asked).toEqual([{ probe: false }]);
    expect(facts.desktop).toEqual({ available: false, error: "no display" });
  });

  it("F-150: Prepare it again is one status request with the prepare flag, and its answer is the desktop kept", async () => {
    const asked: unknown[] = [];
    // As the gateway does: a failed prepare retires the desktop, so a read after it has no reason.
    const request = async (method: string, params: unknown) => {
      if (method !== "computer.status") return {};
      asked.push(params);
      return (params as { probe: boolean }).probe
        ? { configured: true, available: false, error: "the display didn't start" }
        : { configured: true, available: false };
    };
    const facts = await readMachine(request, "otto", [], 1, true);
    expect(asked).toEqual([{ probe: true }]);
    expect(facts.desktop).toEqual({ available: false, error: "the display didn't start" });
    // A prepare that worked: the desktop is available, and nothing is wrong to say.
    const ready = await readMachine(
      async (method) => (method === "computer.status" ? { configured: true, available: true } : {}),
      "otto",
      [],
      1,
      true,
    );
    expect(ready.desktop).toEqual({ available: true, error: null });
  });

  it("F-150: a prepare the gateway refuses, or that never answers, is a failed prepare with its error", async () => {
    const refused = await readMachine(
      async (method, params) => {
        if (method !== "computer.status") return {};
        if ((params as { probe: boolean }).probe)
          throw Object.assign(new Error("The desktop is busy."), { gatewayCode: "UNAVAILABLE" });
        return { configured: true, available: false };
      },
      "otto",
      [],
      1,
      true,
    );
    expect(refused.desktop).toEqual({ available: false, error: "The desktop is busy." });
    const timedOut = await readMachine(
      async (method) => {
        if (method === "computer.status") throw new Error("Request timed out.");
        return {};
      },
      "otto",
      [],
      1,
      true,
    );
    expect(timedOut.desktop).toEqual({ available: false, error: "Request timed out." });
    // A plain read that fails is no desktop to speak of, never a failed prepare.
    const plain = await readMachine(
      async (method) => {
        if (method === "computer.status") throw new Error("Request timed out.");
        return {};
      },
      "otto",
      [],
      1,
    );
    expect(plain.desktop).toBeNull();
  });
});

describe("the computer button (F-139)", () => {
  it("F-139: the computer button shows once the task used the browser tool, and its dot while a browser call runs", () => {
    expect(browserUse(undefined)).toEqual({ used: false, active: false });
    expect(browserUse(transcript("k", [run("r", [step("e", "exec", 1)])]))).toEqual({
      used: false,
      active: false,
    });
    expect(browserUse(transcript("k", [run("r", [step("b", "browser", 1)])]))).toEqual({
      used: true,
      active: false,
    });
    expect(
      browserUse(
        transcript("k", [
          run("r", [step("b", "browser", 1, { status: "running", endedAt: null })]),
        ]),
      ),
    ).toEqual({ used: true, active: true });
  });
});

describe("without the computer plugin: a failed browser call (#1243)", () => {
  const failed = (id: string, at: number) =>
    step(id, "browser", at, { status: "failed", details: { error: "no browser" } });

  it("the task's newest finished browser call, when it failed, with the reason its card reads; none when it succeeded", () => {
    const reason = (s: Step) => String(s.details?.error ?? "");
    expect(
      browserFailure(
        transcript("k", [run("r", [step("ok", "browser", 1_000), failed("f1", 2_000)])]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
    // A later call that worked: the browser can be used.
    expect(
      browserFailure(
        transcript("k", [run("r", [failed("f1", 1_000), step("ok", "browser", 2_000)])]),
        reason,
      ),
    ).toBeNull();
    // A call still running is not finished: the failure before it is still the newest.
    expect(
      browserFailure(
        transcript("k", [
          run("r", [
            failed("f1", 1_000),
            step("b", "browser", 2_000, { status: "running", endedAt: null }),
          ]),
        ]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
    expect(
      browserFailure(
        transcript("k", [
          run(
            "r",
            [failed("x", 1_000)].map((s) => ({ ...s, toolName: "exec" })),
          ),
        ]),
        reason,
      ),
    ).toBeNull();
    expect(browserFailure(undefined, reason)).toBeNull();
  });

  it("only a browser call with a confirmed result counts: one a stopped run closed unanswered hides nothing", () => {
    const reason = (s: Step) => String(s.details?.error ?? "");
    // A stopped run closes a call that never returned as `unknown`, stamped with the run's end.
    expect(
      browserFailure(
        transcript("k", [
          run("r", [
            failed("f1", 1_000),
            step("b", "browser", 2_000, { status: "unknown", endedAt: 9_000 }),
          ]),
        ]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
  });
});

describe("the gateway's computer at work", () => {
  const running = (
    args: Record<string, unknown>,
    details: Record<string, unknown> | null = null,
  ) => ({
    t: transcript("agent:otto:main", [
      run("r1", [
        step("c1", "computer", 1000, {
          status: "running",
          endedAt: null,
          args,
          ...(details ? { details } : {}),
        }),
      ]),
    ]),
  });
  it("is working for a running call on the gateway, and not for one that names another computer", () => {
    expect(computerWorking(running({ action: "screenshot" }))).toBe(true);
    expect(computerWorking(running({ action: "screenshot", target: "gateway" }))).toBe(true);
    expect(computerWorking(running({ action: "screenshot", target: "node" }))).toBe(false);
    expect(computerWorking(running({ action: "click", node: "studio-mac" }))).toBe(false);
    expect(computerWorking(running({ action: "click", environmentId: "env-1" }))).toBe(false);
    expect(computerWorking(running({ action: "click" }, { nodeId: "studio-mac" }))).toBe(false);
  });
});
