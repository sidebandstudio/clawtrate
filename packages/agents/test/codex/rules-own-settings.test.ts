// A bot on Codex with rules runs with the person's own Codex settings: how each start of its
// program says so, and that what the bot may do stays as its permission mode sets it.
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { codexLaunch } from "../../src/codex/launch.ts";
import { CodexAdapter, type ProgramCall, type StartProgram } from "../../src/index.ts";
import { ended, normalize, playCodex, recordedText } from "./replay.ts";

/** The value of each `-c` setting of these arguments that says which folders' settings are used. */
const folderSettings = (args: readonly string[]) =>
  args.filter((arg, at) => args[at - 1] === "-c" && /^project/u.test(arg));
const setAside = (...folders: string[]) => [
  `projects={${folders.map((each) => `${JSON.stringify(each)}={trust_level="untrusted"}`).join(",")}}`,
  "project_root_markers=[]",
];

/** `codex mcp list`, `codex mcp get` and `codex exec`, stood in for, each call kept. */
function programs() {
  const calls: ProgramCall[] = [];
  const start: StartProgram = (call) => {
    calls.push(call);
    let stdout = "Login failure\n";
    if (call.args.includes("list")) stdout = JSON.stringify([{ name: "mail", enabled: true }]);
    if (call.args.includes("get")) stdout = JSON.stringify({ name: "mail", disabled_tools: null });
    return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
  };
  return { calls, start };
}

describe("#4320: a bot on Codex with rules runs with the person's own Codex settings", () => {
  const env = {};
  const base = { cwd: "/bots/ada", instructions: "", env };

  it.each(["shell", "web", "mcp__mail", "mcp__mail__send"])(
    "#4320: with the rule %s its folder is untrusted for the session, and no folder above it is searched",
    (pattern) => {
      const { args } = codexLaunch({ ...base, rules: { deny: [pattern] } }, { path: "codex" });
      expect(folderSettings(args)).toEqual(setAside("/bots/ada"));
      // The person's own hooks stay on.
      expect(args.join(" ")).not.toContain("hooks");
    },
  );

  it("#4320: with no rule its program holds, Codex decides about the folder as it does for the person", () => {
    for (const deny of [undefined, [], ["mcp__clawtrate"], ["mcp__clawtrate__send_gmail"]]) {
      const input = deny === undefined ? base : { ...base, rules: { deny } };
      expect(folderSettings(codexLaunch(input, { path: "codex" }).args)).toEqual([]);
    }
  });

  it("#5080: while a bot asks first, its session runs with the person's own Codex settings too", () => {
    for (const rules of [undefined, { deny: ["mcp__clawtrate"] }, { deny: ["web"] }]) {
      const input = { ...base, permissionMode: "ask" as const, ...(rules && { rules }) };
      expect(folderSettings(codexLaunch(input, { path: "codex" }).args)).toEqual(
        setAside("/bots/ada"),
      );
    }
    const full = codexLaunch({ ...base, permissionMode: "full-access" }, { path: "codex" });
    expect(folderSettings(full.args)).toEqual([]);
  });

  it("#4320: a folder reached through a link is named by its real path and as it is written", () => {
    const root = realpathSync.native(tempDir("codex-rules-"));
    mkdirSync(join(root, 'a "real" folder'));
    symlinkSync(join(root, 'a "real" folder'), join(root, "link"));
    const { args } = codexLaunch(
      { ...base, cwd: join(root, "link"), rules: { deny: ["web"] } },
      { path: "codex" },
    );
    expect(folderSettings(args)).toEqual(
      setAside(join(root, 'a "real" folder'), join(root, "link")),
    );
  });

  it("#4320: the tool servers a rule is checked against, and the tools turned off there, are the person's own too", async () => {
    const { calls, start: startProgram } = programs();
    const start = vi.fn(() => {
      throw new Error("no such program");
    });
    const adapter = new CodexAdapter({ version: "0.0.0", start, startProgram });
    await adapter
      .openSession({ ...base, rules: { deny: ["mcp__mail__send"] } })
      .catch((error: unknown) => error);
    expect(start).toHaveBeenCalledOnce();
    // The person's own servers, every one Codex has, then the settings of the one the rule is about.
    expect(calls.map(({ args }) => args.slice(args.indexOf("mcp")))).toEqual([
      ["mcp", "list", "--json"],
      ["mcp", "list", "--json"],
      ["mcp", "get", "mail", "--json"],
    ]);
    for (const { args } of calls) expect(folderSettings(args)).toEqual(setAside("/bots/ada"));
  });

  it("#4320: a task's name is asked with the same settings", async () => {
    const input = { text: "Person: why does login fail?", env, cwd: "/bots/ada" };
    const named = async (rules?: { deny: string[] }) => {
      const { calls, start: startProgram } = programs();
      const adapter = new CodexAdapter({ version: "0.0.0", startProgram });
      expect(await adapter.nameTask({ ...input, ...(rules && { rules }) })).toBe("Login failure");
      expect(calls).toHaveLength(2);
      return calls.map(({ args }) => folderSettings(args));
    };
    expect(await named({ deny: ["shell"] })).toEqual([
      setAside("/bots/ada"),
      setAside("/bots/ada"),
    ]);
    expect(await named()).toEqual([[], []]);
  });

  it.each([
    ["full-access", "never", { type: "dangerFullAccess" }],
    ["ask", "on-request", { type: "readOnly", networkAccess: false }],
    ["read-only", "never", { type: "readOnly", networkAccess: false }],
  ] as const)(
    "#4320: a rule leaves what a bot in %s may do as it is: its turns say when to ask and the sandbox",
    async (permissionMode, approvalPolicy, sandboxPolicy) => {
      // The recording ran in one mode; what each mode sends is checked below.
      const withoutPolicy = (frame: unknown) => {
        const copy = normalize(frame) as { method?: string; params?: Record<string, unknown> };
        if (copy.method === "turn/start") {
          delete copy.params!.approvalPolicy;
          delete copy.params!.sandboxPolicy;
        }
        return copy;
      };
      const started = async (rules?: { deny: string[] }) => {
        const play = playCodex("simple", { normalize: withoutPolicy });
        const session = await play.open({ permissionMode, ...(rules && { rules }) });
        const text = recordedText(play.recording, "turn/start");
        await session.startTurn({ turnId: "turn-1", text, files: [] });
        await play.events.until(ended);
        const own = rules !== undefined || permissionMode === "ask";
        expect(folderSettings(play.launches[0]!.args)).toHaveLength(own ? 2 : 0);
        return play.sent.filter(({ method }) => method === "turn/start").map((each) => each.params);
      };
      const ruled = await started({ deny: ["web"] });
      expect(ruled).toMatchObject([{ approvalPolicy, sandboxPolicy }]);
      expect(ruled).toEqual(await started());
    },
  );
});
