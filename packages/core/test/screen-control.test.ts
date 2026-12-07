// A bot that can't control the gateway's screen (#1780, F-690): the `computer` call OpenClaw
// 2026.10.6 refuses with `COMPUTER_DRIVER_UNAVAILABLE`, read from the code wherever the gateway puts
// it; the Computer tab's newest call; and Get help's check, from `node.list` and `computer.status`
// as the gateway's own tool chooses. Every name is made up.

import { describe, expect, it } from "vitest";
import {
  desktopCheck,
  helpChecks,
  lineOf,
  noScreenControl,
  parseBridgeCommand,
  readDesktopFacts,
  screenControlRefusal,
  screenControlRefused,
  type ActionCall,
  type DesktopFacts,
  type Run,
  type Step,
} from "../src/index.ts";
import { KEY, openTask } from "./client-harness.ts";

const REFUSED = "COMPUTER_DRIVER_UNAVAILABLE: the Gateway desktop provider is unavailable";
/** What the tool adapter returns for the thrown refusal: these details, and the same JSON as text. */
const adapted = (error: string) => ({ status: "error", tool: "computer", error });

function call(more: Partial<ActionCall> = {}): ActionCall {
  const details = adapted(REFUSED);
  return {
    id: "call_1",
    name: "computer",
    args: { action: "screenshot" },
    status: "returned",
    isError: false,
    text: JSON.stringify(details, null, 2),
    details,
    commandBearing: false,
    startedAt: 1_000,
    endedAt: 1_300,
    fromHistory: false,
    ...more,
  };
}

describe("F-690: the refused call's card", () => {
  it("F-690: says the gateway can't control a screen yet, live, from history's text alone, and from a node", () => {
    const plain = "This gateway can't control its computer's screen yet";
    expect(lineOf(call()).detail).toBe(plain);
    expect(lineOf(call()).outcome).toBe("failed");
    // History that kept no details: the result's JSON text.
    expect(lineOf(call({ details: null, fromHistory: true })).detail).toBe(plain);
    // A node's refusal comes wrapped in the gateway's own code and the error's name.
    const node = adapted(`INVALID_REQUEST: Error: ${REFUSED}`);
    const nodeCall = call({ details: node, text: JSON.stringify(node) });
    expect(lineOf(nodeCall).detail).toBe(plain);
    expect(screenControlRefusal(call())).toBe("gateway");
    expect(screenControlRefusal(nodeCall)).toBe("node");
  });

  it("F-690: keeps the gateway's reason for another code, for words without the code, and for another tool", () => {
    for (const error of [
      "COMPUTER_HOST_BUSY: another execution owns the Gateway computer",
      "the Gateway desktop provider is unavailable",
    ]) {
      const details = adapted(error);
      const line = lineOf(call({ details, text: JSON.stringify(details) }));
      expect(noScreenControl(call({ details, text: JSON.stringify(details) }))).toBe(false);
      expect(line.detail).toBe(error);
    }
    expect(noScreenControl(call({ name: "browser" }))).toBe(false);
  });

  it("F-690: ignores a succeeded computer call whose text quotes the code", () => {
    const okPlain = call({
      details: { status: "ok" },
      text: `${REFUSED}\nwindow Terminal`,
    });
    expect(noScreenControl(okPlain)).toBe(false);
    const okJson = call({
      details: { status: "ok" },
      text: JSON.stringify({ status: "ok", message: REFUSED }),
    });
    expect(noScreenControl(okJson)).toBe(false);
  });
});

function step(
  id: string,
  endedAt: number,
  details: Record<string, unknown>,
  text = JSON.stringify(details),
): Step {
  return {
    id,
    toolName: "computer",
    toolCallId: id,
    status: details.status === "error" ? "failed" : "done",
    startedAt: endedAt - 100,
    endedAt,
    args: { action: "screenshot" },
    details,
    result: { text },
  } as unknown as Step;
}
const runOf = (...steps: Step[]) => ({
  runs: [{ id: "run-1", state: "completed", steps } as unknown as Run],
});

describe("F-690: the Computer tab", () => {
  it("F-690: speaks while the task's newest computer call is the refusal, and not once a later one works", () => {
    const refused = step("tool:a", 2_000, adapted(REFUSED));
    expect(screenControlRefused(runOf(refused))).toBe(true);
    expect(screenControlRefused(runOf(refused, step("tool:b", 3_000, { frameId: "f1" })))).toBe(
      false,
    );
    expect(screenControlRefused(runOf(step("tool:b", 1_000, { frameId: "f1" }), refused))).toBe(
      true,
    );
    // A done step quoting the code in plain text or a JSON message is not a refusal.
    expect(
      screenControlRefused(
        runOf(step("tool:c", 4_000, { status: "ok" }, `${REFUSED}\nwindow Terminal`)),
      ),
    ).toBe(false);
    expect(
      screenControlRefused(
        runOf(
          refused,
          step(
            "tool:d",
            5_000,
            { status: "ok" },
            JSON.stringify({ status: "ok", message: REFUSED }),
          ),
        ),
      ),
    ).toBe(false);
    expect(screenControlRefused(undefined)).toBe(false);
  });
});

const ok = (value: unknown) => ({ status: "fulfilled" as const, value });
const failed = { status: "rejected" as const, reason: new Error("no answer") };
const node = (more: Record<string, unknown>) => ({
  nodeId: "n1",
  displayName: "Studio",
  paired: true,
  commands: ["computer.act", "screen.snapshot"],
  ...more,
});
const noDesktop = ok({ configured: false, available: false });

describe("F-690: Get help's check", () => {
  const outcome = (facts: DesktopFacts) => desktopCheck(facts).outcome;

  it("F-690: reads a machine as able only when it lists both commands, connected now or only paired", () => {
    expect(readDesktopFacts(ok({ nodes: [node({ connected: true })] }), noDesktop)).toEqual({
      nodes: { connected: 1, away: 0 },
      own: { configured: false, available: false, error: null },
    });
    expect(
      readDesktopFacts(
        ok({
          nodes: [
            node({ connected: true, commands: ["computer.act"] }),
            node({ connected: false }),
            node({ connected: false, paired: false }),
          ],
        }),
        failed,
      ),
    ).toEqual({ nodes: { connected: 0, away: 1 }, own: null });
    expect(
      readDesktopFacts(failed, ok({ configured: true, available: false, error: REFUSED })),
    ).toEqual({ nodes: null, own: { configured: true, available: false, error: REFUSED } });
  });

  it("F-690: one fixed sentence: has something, has nothing, or not known", () => {
    const none = { connected: 0, away: 0 };
    const one = { connected: 1, away: 0 };
    const unset = { configured: false, available: false, error: null };
    const yes = desktopCheck({ nodes: one, own: unset });
    expect([yes.outcome, yes.line]).toEqual([
      "ok",
      "Your gateway has something that can see and control a computer's screen.",
    ]);
    expect(outcome({ nodes: null, own: { configured: true, available: true, error: null } })).toBe(
      "ok",
    );
    const no = desktopCheck({ nodes: none, own: unset });
    expect([no.outcome, no.line]).toEqual([
      "problem",
      "Your gateway has nothing that can see and control a computer's screen.",
    ]);
    expect(no.reason).toContain("The Computer tab says how to turn it on.");
    expect(desktopCheck({ nodes: { connected: 0, away: 1 }, own: unset }).reason).toMatch(
      /paired with your gateway, but isn't connected now/,
    );
    // The gateway's own desktop is set up but couldn't start: its words, scrubbed, go behind the "i".
    // OpenClaw checks the gateway's own provider first and never tries a machine while one is set up.
    const broken = desktopCheck({
      nodes: one,
      own: { configured: true, available: false, error: REFUSED },
    });
    expect(broken.outcome).toBe("problem");
    expect(broken.words).toMatch(/the Gateway desktop provider is unavailable$/);
    const notKnown =
      "Clawtrate couldn't tell whether your gateway can see and control a computer's screen.";
    // Set up but not running, with no reason: only the bot's next use would tell, even with a machine.
    const idle = desktopCheck({
      nodes: one,
      own: { configured: true, available: false, error: null },
    });
    expect([idle.outcome, idle.line]).toEqual(["unknown", notKnown]);
    // Without computer.status, a connected machine can't say yes: the gateway may have its own set up.
    expect(outcome({ nodes: one, own: null })).toBe("unknown");
    // Under a machine's wrapped refusal, one connected machine can't say yes from node.list alone.
    const fromNode = desktopCheck({ nodes: one, own: unset, fromNode: true });
    expect([fromNode.outcome, fromNode.line]).toEqual(["unknown", notKnown]);
    expect(fromNode.reason).toMatch(/refused the call/);
    expect(outcome({ nodes: null, own: unset })).toBe("unknown");
    expect(outcome({ nodes: none, own: null })).toBe("unknown");
  });

  it("F-690: opened from the refusal, Help adds the check instead of the bot's account checks", () => {
    const input = {
      connection: { status: "connected", target: 0, gatewayId: "gw-a" },
      origin: { gatewayId: "gw-a", target: 0 },
      read: { kind: "answered", gatewayId: "gw-a" },
      setup: undefined,
      desktop: { nodes: { connected: 0, away: 0 }, own: null },
    } as unknown as Parameters<typeof helpChecks>[0];
    const ids = helpChecks(input).map((each) => each.id);
    expect(ids.at(-1)).toBe("desktop");
    expect(ids).not.toContain("account");
    expect(
      parseBridgeCommand({ type: "helpCheck", subject: { botId: "otto", desktop: true } }),
    ).toEqual({ type: "helpCheck", subject: { botId: "otto", desktop: true } });
    expect(
      parseBridgeCommand({ type: "helpCheck", subject: { botId: "otto", desktop: "node" } }),
    ).toEqual({ type: "helpCheck", subject: { botId: "otto", desktop: "node" } });
  });

  it("F-690: under a machine's wrapped refusal with one connected machine, Help says couldn't tell", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["node.list"] = () => ({ nodes: [node({ connected: true })] });
    gateway.handlers["computer.status"] = () => ({ configured: false, available: false });
    await client.checkHelp({ botId: "otto", desktop: "node" });
    const check = client.state.help?.checks.find((each) => each.id === "desktop");
    expect(check?.outcome).toBe("unknown");
    expect(check?.line).toBe(
      "Clawtrate couldn't tell whether your gateway can see and control a computer's screen.",
    );
    client.stop();
  });

  it("F-690: the client reads the machines and the gateway's own desktop without preparing it, and nothing for other subjects", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["node.list"] = () => ({ nodes: [node({ connected: false })] });
    gateway.handlers["computer.status"] = () => ({ configured: false, available: false });
    const before = gateway.requests.length;
    await client.checkHelp({ botId: "otto", desktop: true });
    const sent = gateway.requests.slice(before);
    expect(sent.find((each) => each.method === "computer.status")?.params).toEqual({
      probe: false,
    });
    const check = client.state.help?.checks.find((each) => each.id === "desktop");
    expect(check?.outcome).toBe("problem");
    expect(check?.reason).toMatch(/isn't connected now/);
    expect(client.state.help?.checks.some((each) => each.id === "account")).toBe(false);
    client.closeHelp();
    const later = gateway.requests.length;
    await client.checkHelp({ botId: "otto", run: { key: KEY, runId: "run-1" } });
    const methods = gateway.requests.slice(later).map((each) => each.method);
    expect(methods).not.toContain("node.list");
    expect(methods).not.toContain("computer.status");
    client.stop();
  });
});
