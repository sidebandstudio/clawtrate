// Clawtrate's guides as a marked section in a bot's AGENTS.md (#532, #544, #628, #795): render,
// find and keep current; each bot's state; Clawtrate's own pass, with nothing asked and no
// switch; and the client's guards. The gateway's half is the guide checks of `pnpm scenarios`
// (guide-checks.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";
import { VOICE_GUIDE, WHERE_GUIDE } from "../src/guide-text.ts";
import {
  findSection,
  GUIDES_LONG_CHARS,
  GUIDES_NOTICE,
  GUIDES_PINNED_SHA256,
  GUIDES_SECTION,
  GUIDES_TEXT,
  GUIDES_VERSION,
  guidesLimit,
  guidesWouldBeCut,
  keepGuidesCurrent,
  MAX_SECTION_SPAN_CHARS,
  oldGuidesKeys,
  readGuideFolders,
  SECTION_FIRST_LINES,
  SECTION_LAST_LINES,
  withSection,
} from "../src/guides.ts";
import type { BotGuidesAnswer } from "../src/guides.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { THREAD_LINK_PREFIX } from "../src/thread-link.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { agentEvent, grantingGateway, openTask as openNamedTask } from "./client-harness.ts";
import { GatewayError, memoryStorage, sleep, testHost, tokenKey, until } from "./fake-gateway.ts";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { ClawtrateClient, CONNECTION_CHANGED, ROUTE_IDENTITY_CHANGED } from "../src/client.ts";
import { PUBLISHED_SECTIONS } from "./guides-published.ts";
import { V2_SECTION, v2Pass } from "./guides-build-v2.ts";
import { V3_SECTION, v3Pass } from "./guides-build-v3.ts";
import { FAST, URL_A } from "./client-harness.ts";

/** The harness's task on a gateway that names itself only once it is given files (`withFiles`). */
const openTask = (options: Parameters<typeof openNamedTask>[0] = {}) => {
  const gateway = options.gateway ?? grantingGateway();
  gateway.handlers["gateway.identity.get"] ??= () => {
    throw new GatewayError({ code: "UNKNOWN_METHOD", message: "gateway.identity.get" });
  };
  return openNamedTask({ ...options, gateway });
};

const hash = (text: string) => sha256Hex(utf8Bytes(text));
/** What the section adds to each prompt, with the blank line after it. */
const GUIDES_SIZE = GUIDES_SECTION.length + 1;
const BOT_FILE = "# AGENTS.md\n\nYou help with the house.\n- Be brief.\n";
const END_LINE = "<!-- clawtrate:guides end -->\n";

/** A section of another version, as a build of Clawtrate writes it: its marker's hash matches. */
function sectionOf(version: number, text: string) {
  const inner = `${GUIDES_NOTICE}\n${text}`;
  return `<!-- clawtrate:guides begin v${version} sha256=${hash(inner)} -->\n${inner}${END_LINE}`;
}
const olderSection = (text = "## An older guide\n") => sectionOf(0, text);
/** A section a later build writes, on another of the person's devices. */
const newerSection = (text = "## A newer guide\n") => sectionOf(GUIDES_VERSION + 1, text);
/** This version's section with a person's or a bot's edit inside its markers. */
const edited = (file = BOT_FILE) => withSection(file).replace("Be warm", "Be cold");

/**
 * A gateway's bots and their AGENTS.md, answering agents.list, .files.get, .files.set and
 * config.get. `hidden`: bots whose files are there but that `agents.list` doesn't show this
 * connection.
 */
function fakeFiles(
  files: Record<string, string | null>,
  workspaces: Record<string, string> = {},
  /** The hash of a file's bytes on disk, where they aren't the UTF-8 of its text. */
  bytesHash: Record<string, string> = {},
  /** What `config.get` answers: by default a config that sets no limit; null, a read that fails. */
  config: Record<string, unknown> | null = {},
  hidden: Record<string, string> = {},
) {
  const store = new Map<string, string | null>([
    ...Object.entries(files),
    ...Object.entries(hidden),
  ]);
  const hashOf = (key: string, content: string) => bytesHash[key] ?? hash(content);
  const sets: { agentId: string; content: string }[] = [];
  /** Every file request, by bot. */
  const asked: string[] = [];
  const faults = { conflicts: 0, refuse: new Set<string>(), unavailable: 0 };
  const folder = (agentId: string) => workspaces[agentId] ?? agentId;
  const request = async (method: string, params: unknown) => {
    const p = params as Record<string, unknown>;
    if (method === "agents.list")
      return {
        defaultId: Object.keys(files)[0] ?? "main",
        mainKey: "main",
        scope: "per-sender",
        agents: Object.keys(files).map((id) => ({ id, workspace: `/w/${folder(id)}` })),
      };
    if (method === "config.get") {
      if (config === null) throw new Error("config.get failed");
      // As both OpenClaw versions answer it: the file's revision beside the one the gateway applied.
      return { config, hash: "h", valid: true, configRevisionHash: "r1", appliedConfigHash: "r1" };
    }
    asked.push(p.agentId as string);
    const key = folder(p.agentId as string);
    const content = store.get(key) ?? null;
    if (method === "agents.files.get")
      return {
        file:
          content === null
            ? { name: "AGENTS.md", missing: true }
            : { name: "AGENTS.md", content, hash: hashOf(key, content) },
      };
    if (method === "agents.files.set") {
      const held =
        content === null ? p.expectedMissing === true : p.expectedHash === hashOf(key, content);
      // The gateway's own refusal, as the protocol client gives it.
      if (faults.refuse.has(key))
        throw new GatewayProtocolRequestError({
          code: "INVALID_REQUEST",
          message: "Workspace document exceeds its write bound",
        });
      // A handler's thrown error: the gateway answers it as `UNAVAILABLE`, `"Error: …"`.
      if (faults.unavailable > 0) {
        faults.unavailable -= 1;
        throw new GatewayProtocolRequestError({
          code: "UNAVAILABLE",
          message: "Error: Workspace access changed while saving an Agent document",
        });
      }
      if (!held || faults.conflicts > 0) {
        faults.conflicts = Math.max(0, faults.conflicts - 1);
        throw Object.assign(new Error("file changed"), {
          details: { type: "agent_file_conflict", name: "AGENTS.md" },
        });
      }
      store.set(key, p.content as string);
      delete bytesHash[key];
      sets.push({ agentId: p.agentId as string, content: p.content as string });
      return { ok: true };
    }
    throw new Error(`unknown method ${method}`);
  };
  return { request, store, sets, faults, asked };
}

describe("the section", () => {
  it("is the two guides between Clawtrate's markers, says changes inside it are replaced, and is bounded", () => {
    const lines = GUIDES_SECTION.split("\n");
    expect(lines[0]).toMatch(/^<!-- clawtrate:guides begin v10 sha256=[a-f0-9]{64} -->$/);
    expect(lines[1]).toBe(GUIDES_NOTICE);
    expect(GUIDES_NOTICE).toBe(
      "<!-- Added by Clawtrate, which keeps it current. Changes inside this section are replaced, so edit outside it. -->",
    );
    // Nothing to turn off any more, so the section names no setting.
    expect(GUIDES_SECTION).not.toContain("Turn it off");
    expect(GUIDES_SECTION.endsWith(END_LINE)).toBe(true);
    expect(GUIDES_TEXT).toBe(`${VOICE_GUIDE}\n\n${WHERE_GUIDE}`);
    expect(GUIDES_SECTION.split(VOICE_GUIDE)).toHaveLength(2);
    expect(GUIDES_SECTION.split(WHERE_GUIDE)).toHaveLength(2);
    // It is in every run's prompt: bounded.
    expect(GUIDES_SIZE).toBe(6_647);
    // Version 5's paragraph on making a bot took it past 4,100 (#1444), version 6's on drafts
    // past 4,900, version 7's on a linked task past 5,000, version 8's on asking past 5,600,
    // version 9's on pictures past 6,200, and version 10's on a bot's name past 6,600.
    expect(GUIDES_SIZE).toBeLessThanOrEqual(6_700);
  });

  it("is added at the top, and every other byte of the file stays as it was", () => {
    for (const before of [
      BOT_FILE,
      "",
      "\n",
      "\nstarts blank",
      "no newline at end",
      "a\r\nb\r\n",
    ]) {
      const added = withSection(before);
      expect(added).toBe(`${GUIDES_SECTION}\n${before}`);
      expect(findSection(added)).toMatchObject({ kind: "ours", current: true, start: 0 });
      // Adding again changes nothing.
      expect(withSection(added)).toBe(added);
    }
    // A byte-order mark stays first: the section goes right after it.
    for (const before of ["\uFEFF# Otto\n", "\uFEFF"]) {
      const added = withSection(before);
      expect(added).toBe(`\uFEFF${GUIDES_SECTION}\n${before.slice(1)}`);
      expect(findSection(added)).toMatchObject({ kind: "ours", current: true, start: 1 });
    }
  });

  it("writes over an older version, or an edit inside its markers, and nothing outside them", () => {
    const below = "\nThe person's own rules.\n- Keep these.\n";
    for (const span of [olderSection(), edited("").slice(0, -1)]) {
      const file = `${span}${below}`;
      expect(withSection(file)).toBe(`${GUIDES_SECTION}${below}`);
      expect(withSection(`\uFEFF${file}`)).toBe(`\uFEFF${GUIDES_SECTION}${below}`);
    }
    expect(findSection(edited())).toMatchObject({ kind: "changed", replaceable: true, start: 0 });
  });

  it("tells a section at the top from one after a blank line, a newer one's included", async () => {
    const newerEdited = newerSection().replace("newer", "edited");
    const state = async (file: string) =>
      (await readGuideFolders(fakeFiles({ pip: file }).request))[0]?.state;
    // A later build's edited section at the top (after a byte-order mark too): that build's.
    expect(await state(newerEdited + BOT_FILE)).toBe("current");
    expect(await state(`\uFEFF${newerEdited}${BOT_FILE}`)).toBe("current");
    // After a blank line it isn't at the top: unclear, and said.
    expect(findSection(`\n${newerEdited}`)).toMatchObject({ kind: "changed", top: false });
    expect(await state(`\n${newerEdited}${BOT_FILE}`)).toBe("unclear");
  });

  it("never writes an older version over a newer one, intact or edited", () => {
    // A later build on another device wrote it: this build leaves it, so the two never take turns.
    for (const file of [
      newerSection() + BOT_FILE,
      newerSection().replace("A newer guide", "An edited guide") + BOT_FILE,
    ]) {
      expect(withSection(file)).toBe(file);
      expect(withSection(`\uFEFF${file}`)).toBe(`\uFEFF${file}`);
    }
    expect(findSection(newerSection())).toMatchObject({ kind: "ours", current: true });
    expect(findSection(newerSection().replace("newer", "edited"))).toMatchObject({
      kind: "changed",
      newer: true,
    });
  });

  it("writes nothing to a file whose markers are out of shape, or whose section isn't at the top", () => {
    const shapes = {
      "the end marker deleted": edited().replace(END_LINE, ""),
      "the begin marker deleted": edited().slice(edited().indexOf("\n") + 1),
      "a quoted end marker below": `${edited()}\nTo turn it off:\n\n\`\`\`\n${END_LINE}\`\`\`\n`,
      "a marker in a code block only": `# Mine\n\n\`\`\`\n${END_LINE}\`\`\`\nMore.\n`,
      "an edited pair lower down": `# Mine\n\n${edited()}`,
      "two sections": `${GUIDES_SECTION}\n${GUIDES_SECTION}`,
      "loose markers":
        "<!-- clawtrate:guides begin v1 -->\nhi\n<!-- clawtrate:guides end -->\nrest\n",
      // The bot deleted its end marker, and the person quotes one in a code block lower down:
      // two markers again, the begin at the top.
      "the end marker deleted, and one quoted below": `${edited().replace(END_LINE, "")}# Mine\nmy rules\nTo remove it, delete down to\n\`\`\`\n${END_LINE}\`\`\`\nmy closing rules\n`,
      // Longer than Clawtrate's own text could make it: the span may hold the person's text.
      "a section longer than its bound": withSection(BOT_FILE).replace(
        "Be warm",
        `Be warm${"!".repeat(20_000)}`,
      ),
      // Intact, but moved by a bot or quoted by a person.
      "a section below other text": `# Mine\nmy rules\n\n${GUIDES_SECTION}\nMore.\n`,
      "a quoted section": `# Mine\n\n\`\`\`\n${GUIDES_SECTION}\`\`\`\nMore.\n`,
      "a quoted older section": `# Mine\n\n\`\`\`\n${olderSection()}\`\`\`\nMore.\n`,
    };
    for (const [name, file] of Object.entries(shapes)) {
      expect(findSection(file), name).toMatchObject({ kind: "changed", replaceable: false });
      expect(withSection(file), name).toBe(file);
    }
    // A marker inside other text is not one: only whole lines count.
    expect(findSection("See `<!-- clawtrate:guides begin` in the docs.\n").kind).toBe("none");
  });

  it("writes nothing when it can't tell where its section ends, the person's text below included", () => {
    const rules = "# My own rules\n- Never book anything on Fridays.\n- Ask before spending.\n";
    // The real end marker deleted; the person keeps a literal one further down, in an HTML block.
    const noEnd = edited().replace(END_LINE, "");
    const cases = {
      "a later end marker in a <pre> block": `${noEnd}\n${rules}\n<pre>\n${END_LINE}</pre>\n`,
      "a later end marker on a line of its own": `${noEnd}\n${rules}\n${END_LINE}\nMore of mine.\n`,
      "a quoted end marker, which isn't a marker line": `${noEnd}\n${rules}\n> ${END_LINE}`,
      "a start marker with no end": `${noEnd}\n${rules}`,
      "its first line edited": edited().replace(GUIDES_NOTICE, "<!-- mine now -->") + rules,
      "its last line edited":
        edited().replace("anyone else never does.", "anyone else does.") + rules,
    };
    for (const [name, file] of Object.entries(cases)) {
      expect(findSection(file), name).toMatchObject({ kind: "changed", replaceable: false });
      expect(withSection(file), name).toBe(file);
      expect(file.endsWith(rules) || file.includes(rules), name).toBe(true);
    }
    // Edited in its middle, with its own first and last lines: Clawtrate's, and written over.
    expect(findSection(edited() + rules)).toMatchObject({ kind: "changed", replaceable: true });
    expect(withSection(edited() + rules)).toBe(`${GUIDES_SECTION}\n${BOT_FILE}${rules}`);
  });

  it("knows the first and last line of every section a build has written", () => {
    for (const section of [GUIDES_SECTION, ...PUBLISHED_SECTIONS.map((each) => each.section)]) {
      const inner = section.split("\n").slice(1, -2);
      expect(SECTION_FIRST_LINES).toContain(inner[0]);
      expect(SECTION_LAST_LINES).toContain(inner.at(-1));
    }
  });

  it("pins the text to its version: changing the text means a new version", () => {
    expect(GUIDES_SECTION.split("\n")[0]).toMatch(
      new RegExp(
        `^<!-- clawtrate:guides begin v${GUIDES_VERSION} sha256=${GUIDES_PINNED_SHA256}[a-f0-9]{48} -->$`,
      ),
    );
    expect(GUIDES_VERSION).toBe(10);
  });
});

describe("the bots' states", () => {
  it("reads each folder once: current, behind (none, older or edited) or unclear", async () => {
    const { request, asked } = fakeFiles(
      {
        pip: withSection(BOT_FILE),
        marlow: edited(),
        otto: olderSection() + BOT_FILE,
        juniper: BOT_FILE,
        main: `# Mine\n\n${GUIDES_SECTION}`,
        newer: newerSection().replace("newer", "edited") + BOT_FILE,
        shared: null,
      },
      { shared: "pip" },
    );
    const folders = await readGuideFolders(request);
    expect(Object.fromEntries(folders.map((f) => [f.bots.join("+"), f.state]))).toEqual({
      "pip+shared": "current",
      marlow: "behind",
      otto: "behind",
      juniper: "behind",
      main: "unclear",
      // A newer build's to keep.
      newer: "current",
    });
    expect(asked.filter((bot) => bot === "pip" || bot === "shared")).toEqual(["pip"]);
  });

  it("says a file couldn't be read rather than guess its state", async () => {
    const folders = await readGuideFolders(async (method) => {
      if (method === "agents.list") return { agents: [{ id: "pip", workspace: "/w/pip" }] };
      throw new Error("missing scope: operator.read");
    });
    expect(folders).toEqual([
      {
        bots: ["pip"],
        state: null,
        long: false,
        utf8: true,
        missing: false,
        error: "missing scope: operator.read",
      },
    ]);
  });
});

describe("keeping the section current", () => {
  it("adds it to every folder once, a shared folder's included, and leaves the current ones", async () => {
    const files = fakeFiles(
      { pip: BOT_FILE, shared: BOT_FILE, otto: withSection(BOT_FILE) },
      { shared: "pip" },
    );
    expect(await keepGuidesCurrent(files.request)).toEqual({
      errors: [],
      wrote: true,
      missing: [],
    });
    expect(files.sets.map((set) => set.agentId)).toEqual(["pip"]);
    expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
    // Again: nothing left to write.
    await keepGuidesCurrent(files.request);
    expect(files.sets).toHaveLength(1);
    // `bot` keeps it to that bot's folder.
    const one = fakeFiles({ pip: BOT_FILE, otto: BOT_FILE });
    await keepGuidesCurrent(one.request, "otto");
    expect(one.sets.map((set) => set.agentId)).toEqual(["otto"]);
  });

  it("adds it again where someone took it out, and writes over an edit inside its markers", async () => {
    const below = "\n# The person's own\n- Keep this line.\n";
    const files = fakeFiles({ pip: BOT_FILE, otto: `${edited("").slice(0, -1)}${below}` });
    await keepGuidesCurrent(files.request);
    expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
    // The edit inside is gone; the text after the end marker is byte for byte as it was.
    expect(files.store.get("otto")).toBe(`${GUIDES_SECTION}${below}`);
    // Someone takes Pip's out again, and a bot edits Otto's: the next pass puts both back.
    files.store.set("pip", BOT_FILE);
    files.store.set("otto", files.store.get("otto")!.replace("Be warm", "Be bold"));
    await keepGuidesCurrent(files.request);
    expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
    expect(files.store.get("otto")).toBe(`${GUIDES_SECTION}${below}`);
  });

  it("brings an older version up to date, and leaves this one or a newer one, edited or not", async () => {
    const newer = newerSection() + BOT_FILE;
    const newerEdited = newerSection().replace("newer", "edited") + BOT_FILE;
    const files = fakeFiles({
      otto: olderSection() + BOT_FILE,
      juniper: withSection(BOT_FILE),
      pip: newer,
      marlow: newerEdited,
    });
    await keepGuidesCurrent(files.request);
    expect(files.sets.map((set) => set.agentId)).toEqual(["otto"]);
    expect(files.store.get("pip")).toBe(newer);
    expect(files.store.get("marlow")).toBe(newerEdited);
  });

  it("two devices of different builds don't take turns: each leaves what the newer wrote", async () => {
    // The file as a later build left it, and as this build leaves it, passes after passes.
    const files = fakeFiles({ pip: newerSection() + BOT_FILE });
    for (let pass = 0; pass < 3; pass += 1) await keepGuidesCurrent(files.request);
    expect(files.sets).toEqual([]);
    // An earlier build's section here is brought up to this one once, then left.
    const older = fakeFiles({ pip: olderSection() + BOT_FILE });
    for (let pass = 0; pass < 3; pass += 1) await keepGuidesCurrent(older.request);
    expect(older.sets).toHaveLength(1);
  });

  it("version 2's build and this one, taking turns on one file, write at most twice and then leave it", async () => {
    // The released version 2 build's own parser and rule (guides-build-v2.ts), as it shipped.
    const v2 = PUBLISHED_SECTIONS.find((each) => each.version === 2)!.section;
    expect(V2_SECTION).toBe(v2);
    const starts = {
      "no section": BOT_FILE,
      "version 2's": `${v2}\n${BOT_FILE}`,
      "version 2's, edited": `${v2.replace("Be warm", "Be bold")}\n${BOT_FILE}`,
      "this version's": withSection(BOT_FILE),
      "this version's, edited": edited(),
    };
    for (const [name, start] of Object.entries(starts)) {
      const files = fakeFiles({ pip: start });
      let v2Writes = 0;
      for (let round = 0; round < 4; round += 1) {
        // The older build's device, then this build's, on the same file.
        const written = v2Pass(files.store.get("pip")!);
        if (written !== null) {
          files.store.set("pip", written);
          v2Writes += 1;
        }
        await keepGuidesCurrent(files.request);
      }
      expect(v2Writes + files.sets.length, name).toBeLessThanOrEqual(2);
      // Settled: this version, and neither build writes it again.
      expect(files.store.get("pip"), name).toBe(withSection(BOT_FILE));
      expect(v2Pass(files.store.get("pip")!), name).toBeNull();
      const before = files.sets.length;
      await keepGuidesCurrent(files.request);
      expect(files.sets, name).toHaveLength(before);
    }
  });

  it("version 3's build and this one, taking turns on one file, write at most twice and then leave it", async () => {
    // The released version 3 build's own parser and rule (guides-build-v3.ts), as it shipped.
    const v3 = PUBLISHED_SECTIONS.find((each) => each.version === 3)!.section;
    expect(V3_SECTION).toBe(v3);
    const starts = {
      "no section": BOT_FILE,
      "version 3's": `${v3}\n${BOT_FILE}`,
      "version 3's, edited": `${v3.replace("Be warm", "Be bold")}\n${BOT_FILE}`,
      "this version's": withSection(BOT_FILE),
      "this version's, edited": edited(),
    };
    for (const [name, start] of Object.entries(starts)) {
      const files = fakeFiles({ pip: start });
      let v3Writes = 0;
      for (let round = 0; round < 4; round += 1) {
        // The older build's device, then this build's, on the same file.
        const written = v3Pass(files.store.get("pip")!);
        if (written !== null) {
          files.store.set("pip", written);
          v3Writes += 1;
        }
        await keepGuidesCurrent(files.request);
      }
      expect(v3Writes + files.sets.length, name).toBeLessThanOrEqual(2);
      // Settled: this version, and neither build writes it again.
      expect(files.store.get("pip"), name).toBe(withSection(BOT_FILE));
      expect(v3Pass(files.store.get("pip")!), name).toBeNull();
      const before = files.sets.length;
      await keepGuidesCurrent(files.request);
      expect(files.sets, name).toHaveLength(before);
    }
  });

  it("one writer at a time: a write held to a hash another device changed reads again, once", async () => {
    // Another device adds the section between this pass's read and its write.
    const files = fakeFiles({ pip: BOT_FILE });
    let first = true;
    const racing: (method: string, params: unknown) => Promise<unknown> = (method, params) => {
      if (method === "agents.files.set" && first) {
        first = false;
        files.store.set("pip", withSection(BOT_FILE));
      }
      return files.request(method, params);
    };
    expect(await keepGuidesCurrent(racing)).toEqual({ errors: [], wrote: false, missing: [] });
    // The other device's write stands; nothing was written over it.
    expect(files.sets).toEqual([]);
    expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
    // Changed again on the retry: left, and said, until the next occasion.
    const busy = fakeFiles({ pip: BOT_FILE });
    busy.faults.conflicts = 2;
    expect((await keepGuidesCurrent(busy.request)).errors).toEqual([
      "pip: AGENTS.md kept changing while Clawtrate wrote it, so it was left as it is.",
    ]);
    expect(busy.store.get("pip")).toBe(BOT_FILE);
  });

  it("a write that fails is tried once per pass, not in a loop, and again at the next pass", async () => {
    for (const fault of ["refuse", "unavailable"] as const) {
      const files = fakeFiles({ pip: BOT_FILE });
      if (fault === "refuse") files.faults.refuse.add("pip");
      else files.faults.unavailable = 1;
      let writes = 0;
      const counting = (method: string, params: unknown) => {
        if (method === "agents.files.set") writes += 1;
        return files.request(method, params);
      };
      const first = await keepGuidesCurrent(counting);
      expect(writes, fault).toBe(1);
      expect(first.errors, fault).toEqual([
        fault === "refuse"
          ? "pip: Workspace document exceeds its write bound"
          : "pip: Error: Workspace access changed while saving an Agent document",
      ]);
      // Nothing is remembered: the next pass tries again, and writes once the gateway lets it.
      files.faults.refuse.clear();
      await keepGuidesCurrent(counting);
      expect(writes, fault).toBe(2);
      expect(files.store.get("pip"), fault).toBe(withSection(BOT_FILE));
    }
  });

  it("writes nothing for a bot the gateway doesn't list to this connection", async () => {
    const files = fakeFiles({ pip: BOT_FILE }, {}, {}, {}, { secret: BOT_FILE });
    await keepGuidesCurrent(files.request);
    await keepGuidesCurrent(files.request, "secret");
    expect(files.asked).not.toContain("secret");
    expect(files.store.get("secret")).toBe(BOT_FILE);
  });

  it("never makes a file that doesn't exist yet: the gateway makes it on the bot's next run", async () => {
    for (const bot of [undefined, "pip"]) {
      const files = fakeFiles({ pip: null, otto: BOT_FILE });
      const result = await keepGuidesCurrent(files.request, bot);
      expect(files.store.get("pip")).toBeNull();
      expect(result.missing).toEqual(["pip"]);
    }
    const [folder] = await readGuideFolders(fakeFiles({ pip: null }).request);
    expect(folder).toMatchObject({ state: "behind", missing: true });
  });

  it("never writes a file that isn't plain UTF-8, so its bytes are never rewritten", async () => {
    // Latin-1 "café règles": the gateway gives the text with U+FFFD and the hash of the bytes.
    const bytes = Uint8Array.from([...`# Otto\ncaf\xe9 r\xe8gles\n`].map((c) => c.charCodeAt(0)));
    const text = "# Otto\ncaf� r�gles\n";
    for (const content of [text, olderSection() + text, edited(text)]) {
      const files = fakeFiles({ otto: content }, {}, { otto: sha256Hex(bytes) });
      expect(await keepGuidesCurrent(files.request)).toEqual({
        errors: [],
        wrote: false,
        missing: [],
      });
      expect(files.sets).toEqual([]);
      const [folder] = await readGuideFolders(files.request);
      expect(folder).toMatchObject({ utf8: false, error: null });
    }
  });

  it("writes nothing to a file whose markers are out of shape, or whose section moved", async () => {
    for (const file of [
      `${edited().replace(END_LINE, "")}\n# Mine\n- keep\n\n<pre>\n${END_LINE}</pre>\n`,
      edited().replace(END_LINE, ""),
      `# Mine\nmy rules\n\n${GUIDES_SECTION}\nMore.\n`,
      `# Mine\n\n\`\`\`\n${olderSection()}\`\`\`\nMore.\n`,
    ]) {
      const files = fakeFiles({ pip: file });
      await keepGuidesCurrent(files.request);
      expect(files.sets).toEqual([]);
      expect((await readGuideFolders(files.request))[0]?.state).toBe("unclear");
    }
  });
});

describe("the gateway's length limit", () => {
  it("takes the gateway's own limit for a bot's AGENTS.md, as OpenClaw resolves it", () => {
    const answer = (agents: Record<string, unknown>) => ({ config: { agents }, hash: "h" });
    expect(guidesLimit({}, "pip")).toBe(GUIDES_LONG_CHARS);
    expect(guidesLimit(answer({ defaults: { bootstrapMaxChars: 10_000 } }), "pip")).toBe(10_000);
    // The bot's own value comes first, from either roster shape, by its id in any case.
    const own = { bootstrapMaxChars: 8_000 };
    expect(
      guidesLimit(
        answer({ defaults: { bootstrapMaxChars: 10_000 }, entries: { Pip: own } }),
        "pip",
      ),
    ).toBe(8_000);
    expect(guidesLimit(answer({ list: [{ id: "pip", ...own }] }), "pip")).toBe(8_000);
    expect(guidesLimit(answer({ list: [{ id: "otto", ...own }] }), "pip")).toBe(GUIDES_LONG_CHARS);
    // Never more than the total for all instruction files, which AGENTS.md comes first in.
    expect(
      guidesLimit(
        answer({ defaults: { bootstrapMaxChars: 50_000, bootstrapTotalMaxChars: 30_000 } }),
        "pip",
      ),
    ).toBe(30_000);
    expect(guidesLimit(answer({ defaults: { bootstrapMaxChars: 90_000 } }), "pip")).toBe(60_000);
    // Only a positive number counts, rounded down.
    for (const bad of [0, -5, "9000", null, Number.NaN])
      expect(guidesLimit(answer({ defaults: { bootstrapMaxChars: bad } }), "pip")).toBe(
        GUIDES_LONG_CHARS,
      );
    expect(guidesLimit(answer({ defaults: { bootstrapMaxChars: 9_999.9 } }), "pip")).toBe(9_999);
  });

  it("never grows a file past the gateway's limit, an older or edited section's span included", async () => {
    const long = `# Pip\n${"x".repeat(GUIDES_LONG_CHARS - GUIDES_SIZE)}\n`;
    // Exactly at the limit once added, measured without trailing whitespace, as the gateway does.
    const edge = `# Pip\n${"x".repeat(GUIDES_LONG_CHARS - GUIDES_SIZE - 6)}\n\n\n\n`;
    // An older section is measured with its own span replaced, not with a second section.
    const olderNearLimit = `${olderSection("## Old\n")}${"y".repeat(GUIDES_LONG_CHARS - GUIDES_SIZE - 10)}\n`;
    const files = fakeFiles({ pip: long, otto: BOT_FILE, juniper: edge, marlow: olderNearLimit });
    const folders = await readGuideFolders(files.request);
    expect(folders.map((f) => [f.bots[0], f.long])).toEqual([
      ["pip", true],
      ["otto", false],
      ["juniper", false],
      ["marlow", false],
    ]);
    for (const content of [long, olderSection("## Old\n") + long])
      for (const bot of [undefined, "pip"]) {
        const files = fakeFiles({ pip: content });
        // Logged, as a refused write is.
        expect((await keepGuidesCurrent(files.request, bot)).errors).toEqual([
          "pip: AGENTS.md is too long to take Clawtrate's section, so it was left as it is.",
        ]);
        expect(files.sets).toEqual([]);
      }
    // A lowered limit counts: 8,000 characters fit 10,000 whole; with the section they wouldn't.
    const file = `# Pip\n${"x".repeat(8_000)}\n`;
    const config = { agents: { defaults: { bootstrapMaxChars: 10_000 } } };
    const lowered = fakeFiles({ pip: file }, {}, {}, config);
    await keepGuidesCurrent(lowered.request);
    expect(lowered.sets).toEqual([]);
    expect((await readGuideFolders(lowered.request))[0]?.long).toBe(true);
    // At the default limit it fits, and is written.
    const plain = fakeFiles({ pip: file });
    await keepGuidesCurrent(plain.request);
    expect(plain.sets).toHaveLength(1);
  });

  it("reads the limit again just before writing, and leaves the file when it no longer fits", async () => {
    // 9,500 characters fit a limit of 10,000 whole; with the section they wouldn't.
    const long = `# Pip\n${"x".repeat(9_500)}\n`;
    const said = "pip: AGENTS.md is too long to take Clawtrate's section, so it was left as it is.";
    for (const [name, second, written, errors] of [
      // Found by the second read, it is said as the first is.
      ["lowered while the pass read the files", 10_000, 0, [said]],
      ["unchanged", null, 1, []],
      // A limit the second read can't establish leaves the file, and isn't said as a refusal.
      ["not known at the second read", "unknown", 0, []],
    ] as const) {
      const files = fakeFiles({ pip: long });
      let reads = 0;
      const request = (method: string, params: unknown) => {
        if (method !== "config.get") return files.request(method, params);
        reads += 1;
        const limit = reads === 1 ? null : second;
        return Promise.resolve({
          config:
            limit === null || limit === "unknown"
              ? {}
              : { agents: { defaults: { bootstrapMaxChars: limit } } },
          hash: "h",
          valid: limit !== "unknown",
          configRevisionHash: limit === "unknown" ? null : "r1",
          appliedConfigHash: "r1",
        });
      };
      expect((await keepGuidesCurrent(request)).errors, name).toEqual(errors);
      expect(reads, name).toBe(2);
      expect(files.sets, name).toHaveLength(written);
    }
  });

  it("writes nothing while the limit can't be read, and writes at the next occasion", async () => {
    const files = fakeFiles({ pip: BOT_FILE, otto: olderSection() + BOT_FILE }, {}, {}, null);
    await keepGuidesCurrent(files.request);
    expect(files.sets).toEqual([]);
    const later = fakeFiles({ pip: BOT_FILE }, {}, {}, {});
    await keepGuidesCurrent(later.request);
    expect(later.store.get("pip")).toBe(withSection(BOT_FILE));
  });

  it("writes nothing while the gateway's settings file is invalid or not yet applied, as its answer says", async () => {
    // 9,500 characters fit a gateway limit of 10,000 whole; with the section they wouldn't.
    const long = `# Pip\n${"x".repeat(9_500)}\n`;
    const answers: [string, Record<string, unknown>, number][] = [
      // An invalid file reads every setting unset: its limit would read 20,000 though it may be lower.
      [
        "invalid",
        { valid: false, config: {}, issues: [], configRevisionHash: null, appliedConfigHash: "r1" },
        0,
      ],
      [
        "applied",
        { valid: true, config: {}, configRevisionHash: "r2", appliedConfigHash: "r2" },
        1,
      ],
      [
        "not applied yet",
        { valid: true, config: {}, configRevisionHash: "r2", appliedConfigHash: "r1" },
        0,
      ],
      [
        "no applied revision",
        { valid: true, config: {}, configRevisionHash: "r2", appliedConfigHash: null },
        0,
      ],
      ["no revisions", { valid: true, config: {} }, 0],
    ];
    for (const [name, fields, written] of answers) {
      const files = fakeFiles({ pip: long });
      const request: (method: string, params: unknown) => Promise<unknown> = (method, params) =>
        method === "config.get"
          ? Promise.resolve({ hash: "h", ...fields })
          : files.request(method, params);
      await keepGuidesCurrent(request);
      expect(files.sets, name).toHaveLength(written);
    }
  });

  it("takes a folder's limit only when the config names no bot this connection isn't shown", async () => {
    // Otto shares Pip's folder, with a lower limit, and the gateway doesn't list him here.
    const file = `# Pip\n${"x".repeat(9_500)}\n`;
    const hidden = { agents: { list: [{ id: "pip" }, { id: "otto", bootstrapMaxChars: 10_000 }] } };
    const files = fakeFiles({ pip: file }, {}, {}, hidden);
    await keepGuidesCurrent(files.request);
    expect(files.sets).toEqual([]);
    // Every bot the config names is listed: the folder's limit is theirs, and it fits.
    const all = fakeFiles({ pip: file }, {}, {}, { agents: { list: [{ id: "Pip" }] } });
    await keepGuidesCurrent(all.request);
    expect(all.sets).toHaveLength(1);
  });
});

describe("workspace folders", () => {
  /**
   * A gateway with workspace paths as `agents.list` reports them, an optional case-folding disk,
   * and one config per `config.get` (the last one repeats).
   */
  function fakeWorkspaceFiles(
    bots: { id: string; workspace?: string }[],
    files: Record<string, string | null>,
    config: Record<string, unknown> | Record<string, unknown>[] = {},
    foldCase = false,
  ) {
    const normalize = (path: string) => (foldCase ? path.toLowerCase() : path);
    const configs = Array.isArray(config) ? [...config] : [config];
    const store = new Map<string, string | null>(
      Object.entries(files).map(([path, content]) => [normalize(path), content]),
    );
    const byId = new Map(bots.map((bot) => [bot.id, bot.workspace ?? bot.id]));
    const gets: string[] = [];
    const setAttempts: string[] = [];
    const conflicts: string[] = [];
    const sets: { agentId: string; content: string }[] = [];
    const request = async (method: string, params: unknown) => {
      const p = params as Record<string, unknown>;
      if (method === "agents.list")
        return {
          defaultId: bots[0]?.id ?? "main",
          mainKey: "main",
          scope: "per-sender",
          agents: bots.map(({ id, workspace }) =>
            workspace === undefined ? { id } : { id, workspace },
          ),
        };
      if (method === "config.get")
        return {
          config: configs.length > 1 ? configs.shift() : configs[0],
          hash: "h",
          valid: true,
          configRevisionHash: "r1",
          appliedConfigHash: "r1",
        };
      const agentId = p.agentId as string;
      const key = normalize(byId.get(agentId) ?? agentId);
      const content = store.get(key) ?? null;
      if (method === "agents.files.get") {
        gets.push(agentId);
        return {
          file:
            content === null
              ? { name: "AGENTS.md", missing: true }
              : { name: "AGENTS.md", content, hash: hash(content) },
        };
      }
      if (method === "agents.files.set") {
        setAttempts.push(agentId);
        const held =
          content === null ? p.expectedMissing === true : p.expectedHash === hash(content);
        if (!held) {
          conflicts.push(agentId);
          throw Object.assign(new Error("file changed"), {
            details: { type: "agent_file_conflict", name: "AGENTS.md" },
          });
        }
        store.set(key, p.content as string);
        sets.push({ agentId, content: p.content as string });
        return { ok: true };
      }
      throw new Error(`unknown method ${method}`);
    };
    return { request, store, gets, setAttempts, conflicts, sets };
  }

  it("case-only spellings stay two groups, each held to the lowest limit across both", async () => {
    const bots = [
      { id: "pip", workspace: "/srv/bots" },
      { id: "otto", workspace: "/srv/Bots" },
    ];
    const config = { agents: { list: [{ id: "pip" }, { id: "otto", bootstrapMaxChars: 10_000 }] } };

    // On a case-sensitive disk each spelling keeps its own file current.
    const bothShort = fakeWorkspaceFiles(
      bots,
      { "/srv/bots": BOT_FILE, "/srv/Bots": "# Otto\n" },
      config,
    );
    expect((await readGuideFolders(bothShort.request)).map((f) => f.bots)).toEqual([
      ["pip"],
      ["otto"],
    ]);
    expect(await keepGuidesCurrent(bothShort.request)).toEqual({
      errors: [],
      wrote: true,
      missing: [],
    });
    expect(bothShort.sets.map((s) => s.agentId)).toEqual(["pip", "otto"]);
    expect(bothShort.store.get("/srv/bots")).toBe(withSection(BOT_FILE));
    expect(bothShort.store.get("/srv/Bots")).toBe(withSection("# Otto\n"));

    // Pip's file (9,500 chars) fits Pip's 20,000 limit, but is held to Otto's 10,000 limit.
    const long = `# Bots\n${"x".repeat(9_500)}\n`;
    const bothLong = fakeWorkspaceFiles(bots, { "/srv/bots": long, "/srv/Bots": long }, config);
    expect((await readGuideFolders(bothLong.request)).map((f) => [f.bots, f.long])).toEqual([
      [["pip"], true],
      [["otto"], true],
    ]);
    await keepGuidesCurrent(bothLong.request);
    await keepGuidesCurrent(bothLong.request, "pip");
    expect(bothLong.sets).toEqual([]);

    // When only Otto's file is too long, Pip's short file still gets the section under the 10,000 limit.
    const mixed = fakeWorkspaceFiles(bots, { "/srv/bots": BOT_FILE, "/srv/Bots": long }, config);
    expect((await readGuideFolders(mixed.request)).map((f) => [f.bots, f.long])).toEqual([
      [["pip"], false],
      [["otto"], true],
    ]);
    await keepGuidesCurrent(mixed.request);
    expect(mixed.sets.map((s) => s.agentId)).toEqual(["pip"]);
  });

  it("a case-only sibling's limit holds at the first check and at the one before the write", async () => {
    const bots = [
      { id: "pip", workspace: "/srv/bots" },
      { id: "otto", workspace: "/srv/Bots" },
    ];
    const ottoAt = (limit: number) => ({
      agents: { list: [{ id: "pip" }, { id: "otto", bootstrapMaxChars: limit }] },
    });
    // With the section, this fits Pip's own 20,000 limit but not 10,000.
    const long = `# Bots\n${"x".repeat(9_500)}\n`;

    const lowFirst = fakeWorkspaceFiles(bots, { "/srv/bots": long }, [
      ottoAt(10_000),
      ottoAt(20_000),
    ]);
    await keepGuidesCurrent(lowFirst.request, "pip");
    expect(lowFirst.sets).toEqual([]);

    const lowLast = fakeWorkspaceFiles(bots, { "/srv/bots": long }, [
      ottoAt(20_000),
      ottoAt(10_000),
    ]);
    await keepGuidesCurrent(lowLast.request, "pip");
    expect(lowLast.sets).toEqual([]);

    const neverLow = fakeWorkspaceFiles(bots, { "/srv/bots": long }, [
      ottoAt(20_000),
      ottoAt(20_000),
    ]);
    await keepGuidesCurrent(neverLow.request, "pip");
    expect(neverLow.sets.map((s) => s.agentId)).toEqual(["pip"]);
  });

  it("on a fake gateway whose files fold case, the second group's write is refused on its hash, re-reads current, and writes nothing more", async () => {
    const bots = [
      { id: "pip", workspace: "/srv/bots" },
      { id: "otto", workspace: "/srv/Bots" },
    ];
    const folded = fakeWorkspaceFiles(bots, { "/srv/bots": BOT_FILE }, {}, true);

    // Hold both groups' initial reads until both have the original hash, then let Pip write first.
    let initialReads = 0;
    let releaseReads = () => {};
    const bothRead = new Promise<void>((resolve) => (releaseReads = resolve));
    let releaseSecondWrite = () => {};
    const firstWrote = new Promise<void>((resolve) => (releaseSecondWrite = resolve));
    const racing = async (method: string, params: unknown) => {
      const p = params as Record<string, unknown>;
      if (method === "agents.files.get" && initialReads < 2) {
        const answer = await folded.request(method, params);
        initialReads += 1;
        if (initialReads === 2) releaseReads();
        await bothRead;
        return answer;
      }
      if (method === "agents.files.set" && p.agentId === "otto") {
        await firstWrote;
        return folded.request(method, params);
      }
      const answer = await folded.request(method, params);
      if (method === "agents.files.set" && p.agentId === "pip") releaseSecondWrite();
      return answer;
    };

    const [first, second] = await Promise.all([
      keepGuidesCurrent(racing, "pip"),
      keepGuidesCurrent(racing, "otto"),
    ]);
    expect(first).toEqual({ errors: [], wrote: true, missing: [] });
    expect(second).toEqual({ errors: [], wrote: false, missing: [] });
    expect(folded.sets.map((s) => s.agentId)).toEqual(["pip"]);
    expect(folded.setAttempts).toEqual(["pip", "otto"]);
    expect(folded.conflicts).toEqual(["otto"]);
    expect(folded.gets.filter((id) => id === "otto")).toHaveLength(2);
    expect(folded.store.get("/srv/bots")).toBe(withSection(BOT_FILE));

    // In one sequential pass, the second group reads the already-current file and writes nothing.
    const sequential = fakeWorkspaceFiles(bots, { "/srv/bots": BOT_FILE }, {}, true);
    expect(await keepGuidesCurrent(sequential.request)).toEqual({
      errors: [],
      wrote: true,
      missing: [],
    });
    expect(sequential.sets.map((s) => s.agentId)).toEqual(["pip"]);
    expect(sequential.conflicts).toEqual([]);
    expect(sequential.store.get("/srv/bots")).toBe(withSection(BOT_FILE));
  });
});

describe("the guides in the client", () => {
  const adminStorage = () =>
    memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
      }),
    });
  const withFiles = <T extends { handlers: Record<string, (params: unknown) => unknown> }>(
    gateway: T,
    files: ReturnType<typeof fakeFiles>,
  ) => {
    // A gateway error the files give goes out as the gateway's own frame, with its code.
    for (const method of ["agents.list", "agents.files.get", "agents.files.set", "config.get"])
      gateway.handlers[method] = (params) =>
        files.request(method, params).catch((error: unknown) => {
          if (error instanceof GatewayProtocolRequestError)
            throw new GatewayError({ code: error.gatewayCode, message: error.message });
          throw error;
        });
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gw-a" });
    return gateway;
  };
  type Client = Awaited<ReturnType<typeof openTask>>["client"];
  /** Connect again, wait until Clawtrate's own change after it has finished, and read. */
  const reconnect = async (client: Client, gateway: { dropAll(): void }) => {
    const spy = vi.spyOn(client as unknown as { keepGuides: () => Promise<void> }, "keepGuides");
    const was = client.state.connection.connectedAt;
    const decided = spy.mock.results.length;
    gateway.dropAll();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.connectedAt !== was,
    );
    await until(() => spy.mock.results.length > decided);
    await spy.mock.results.at(-1)?.value;
    spy.mockRestore();
    return client.readBotGuides();
  };

  it("on a connect with admin access, keeps every bot's section current, with no call from the screen", async () => {
    const files = fakeFiles(
      { pip: BOT_FILE, otto: null, shared: BOT_FILE, marlow: edited() },
      { shared: "pip" },
    );
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    try {
      const read = await reconnect(client, gateway);
      expect(read.folders.map((f) => [f.bots.join("+"), f.state, f.missing])).toEqual([
        ["pip+shared", "current", false],
        // Otto's file doesn't exist yet: the gateway makes it on Otto's next run, so it's left.
        ["otto", "behind", true],
        ["marlow", "current", false],
      ]);
      expect(files.store.get("otto")).toBeNull();
      expect(files.sets.map((set) => set.agentId)).toEqual(["pip", "marlow"]);
      // Someone takes Pip's out: the next connect puts it back, and only it.
      files.store.set("pip", BOT_FILE);
      await reconnect(client, gateway);
      expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
      expect(files.sets.map((set) => set.agentId)).toEqual(["pip", "marlow", "pip"]);
    } finally {
      client.stop();
    }
  });

  it("a device that had turned the switch off gets the section on its first connect, and forgets the switch", async () => {
    const storage = adminStorage();
    // What builds before #795 kept: off for this gateway, and off for gateways it hadn't seen.
    for (const key of oldGuidesKeys("gw-a"))
      await storage.set(key, JSON.stringify({ on: false, bots: [] }));
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage });
    withFiles(gateway, files);
    try {
      await reconnect(client, gateway);
      expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
      await until(() => oldGuidesKeys("gw-a").every((key) => !storage.data.has(key)));
    } finally {
      client.stop();
    }
  });

  it("writes nothing below admin, or from a read-only viewer, and takes no change from a viewer", async () => {
    for (const options of [
      { held: INTERACTIVE_SCOPES },
      { storage: adminStorage(), client: { readOnly: true } },
    ]) {
      const files = fakeFiles({ pip: BOT_FILE, otto: olderSection() + BOT_FILE });
      const { client, gateway } = await openTask(options);
      withFiles(gateway, files);
      try {
        const shown = await reconnect(client, gateway);
        expect(shown.folders.map((f) => f.state)).toEqual(["behind", "behind"]);
        expect(files.sets).toEqual([]);
      } finally {
        client.stop();
      }
    }
    // There is no switch: a viewer of an earlier build asking to change the guides is refused.
    for (const change of [
      { action: "switch", on: false },
      { action: "add", bots: ["pip"] },
      { action: "replace", bot: "pip", shown: "" },
      { action: "remove", bots: ["pip"] },
    ])
      expect(() =>
        parseBridgeCommand({
          type: "changeBotGuides",
          change,
          stamp: { gatewayId: "gw-a", target: 1 },
        }),
      ).toThrow();
  });

  it("adds the section to a file the gateway made after a run ended, once per bot per connection", async () => {
    const files = fakeFiles({ pip: BOT_FILE, otto: null });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    const endRun = (run: string) =>
      gateway.emit("agent", agentEvent(run, 1, "lifecycle", { phase: "end" }, "agent:otto:main"));
    const ottoReads = () => files.asked.filter((bot) => bot === "otto").length;
    try {
      await reconnect(client, gateway);
      expect(files.store.get("otto")).toBeNull();
      // Otto's run ends before the gateway made the file: read once, still missing, left.
      const reads = ottoReads();
      endRun("run-1");
      await until(() => ottoReads() > reads);
      await client.readBotGuides();
      expect(files.store.get("otto")).toBeNull();
      // The gateway made it on that run; another run's end doesn't read it again here.
      files.store.set("otto", "# Otto's template\n");
      const after = ottoReads();
      endRun("run-2");
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      expect(ottoReads()).toBe(after);
      // The next connect reads it again, and adds the section to the gateway's own file.
      await reconnect(client, gateway);
      expect(files.store.get("otto")).toBe(withSection("# Otto's template\n"));
    } finally {
      client.stop();
    }
  });

  it("adds the section to a file the gateway made once a run of the bot ends, with no reconnect", async () => {
    const files = fakeFiles({ otto: null });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    try {
      await reconnect(client, gateway);
      files.store.set("otto", "# Otto's template\n");
      gateway.emit(
        "agent",
        agentEvent("run-1", 1, "lifecycle", { phase: "end" }, "agent:otto:main"),
      );
      await until(() => files.store.get("otto") === withSection("# Otto's template\n"));
    } finally {
      client.stop();
    }
  });

  it("adds the section to a bot made outside Clawtrate while the app is open, with no reconnect", async () => {
    const listed: Record<string, string | null> = { pip: withSection(BOT_FILE) };
    const files = fakeFiles(listed);
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    try {
      await reconnect(client, gateway);
      expect(files.sets).toEqual([]);
      // The gateway's CLI makes Juniper; the gateway says its config changed.
      listed.juniper = BOT_FILE;
      files.store.set("juniper", BOT_FILE);
      gateway.emit("config.changed", {});
      await until(() => files.store.get("juniper") === withSection(BOT_FILE));
      expect(files.sets.map((set) => set.agentId)).toEqual(["juniper"]);
    } finally {
      client.stop();
    }
  });

  it("a read made while the change after a connect runs shows what that change leaves", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    // The change's write waits until the read has been asked for.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const set = gateway.handlers["agents.files.set"]!;
    gateway.handlers["agents.files.set"] = async (params) => {
      await held;
      return set(params);
    };
    try {
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.connectedAt !== was,
      );
      await until(() => files.asked.includes("pip"));
      const read = client.readBotGuides();
      release();
      expect((await read).folders[0]?.state).toBe("current");
    } finally {
      client.stop();
    }
  });

  it("a Settings read whose connection changes on the way reads nothing more on the new one", async () => {
    const files = fakeFiles({ pip: BOT_FILE, otto: BOT_FILE });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    try {
      await reconnect(client, gateway);
      // The connection changes while the gateway's limit is read, between the list and the files.
      const config = gateway.handlers["config.get"]!;
      let once = true;
      gateway.handlers["config.get"] = async (params) => {
        if (once) {
          once = false;
          const was = client.state.connection.connectedAt;
          gateway.dropAll();
          await until(
            () =>
              client.state.connection.status === "connected" &&
              client.state.connection.connectedAt !== was,
          );
          // The new connection's own change after its connect is done before the files are asked.
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
        }
        return config(params);
      };
      const asked = files.asked.length;
      const read = await client.readBotGuides();
      // Without the binding, it would read the files on the new connection and show them as this one's.
      expect(read.stamp.gatewayId).toBeNull();
      expect(read.folders.every((f) => f.error === CONNECTION_CHANGED)).toBe(true);
      expect(files.asked.slice(asked).length).toBeLessThanOrEqual(2);
    } finally {
      client.stop();
    }
  });

  /** A client on a saved route bound to `gw-a`, whose gateway names itself as `named` gives. */
  async function routed(
    files: ReturnType<typeof fakeFiles>,
    named: () => string,
    /** Held until it settles: the reply that names the gateway. */
    naming: Promise<void> = Promise.resolve(),
  ) {
    const gateway = withFiles(grantingGateway(), files);
    const ROUTE = ".openclaw-guides-check";
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null, route: ROUTE, gatewayId: "gw-a" }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
        route: ROUTE,
      }),
    });
    // The connect's reads of the gateway's name fail, as on a gateway still starting: the
    // client's own retry, half a second on, is the first to get it.
    let reads = 0;
    gateway.handlers["gateway.identity.get"] = async () => {
      reads += 1;
      if (reads <= 2) throw new Error("not ready");
      await naming;
      return { deviceId: named() };
    };
    const client = new ClawtrateClient(testHost(gateway, storage), {
      ...FAST,
      localConnect: () => ({
        createSocket: (url) => gateway.createWebSocket(url),
        verify: async () => true,
      }),
    });
    await client.start();
    return { client, gateway, reads: () => reads };
  }

  it("on a saved route, writes nothing while the gateway's name is unknown, and nothing ever when it names another gateway", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, reads } = await routed(files, () => "gw-other");
    try {
      await until(() => client.state.connection.error?.code === ROUTE_IDENTITY_CHANGED, 8_000);
      expect(reads()).toBeGreaterThanOrEqual(2);
      await sleep(600);
      expect(files.sets).toEqual([]);
      expect(files.store.get("pip")).toBe(BOT_FILE);
    } finally {
      client.stop();
    }
  });

  it("on a saved route, keeps the section current once the gateway names itself as that route's, once", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    let name = () => {};
    const naming = new Promise<void>((done) => (name = done));
    const { client, reads } = await routed(files, () => "gw-a", naming);
    try {
      // The retry's ask for the name is under way and held: nothing is written meanwhile.
      await until(() => client.state.connection.status === "connected" && reads() >= 3, 8_000);
      await sleep(100);
      expect(client.state.connection.gatewayId).toBeNull();
      expect(files.sets).toEqual([]);
      name();
      // The retry names it: the change runs then, with no reconnect, and only once.
      await until(() => files.sets.length === 1, 8_000);
      expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
      await sleep(600);
      expect(files.sets).toHaveLength(1);
      // One pass: one read of Pip's file, and one write.
      expect(files.asked).toEqual(["pip", "pip"]);
    } finally {
      client.stop();
    }
  });

  it("F-566 on a route loaded unbound, writes nothing while the saved record that another client bound is checked", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const gateway = withFiles(grantingGateway(), files);
    const ROUTE = ".openclaw-guides-check";
    const unbound = { url: URL_A, token: null, route: ROUTE };
    const storage = memoryStorage({
      connection: JSON.stringify(unbound),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
        route: ROUTE,
      }),
    });
    let name = () => {};
    const naming = new Promise<void>((done) => (name = done));
    gateway.handlers["gateway.identity.get"] = async () => {
      await naming;
      return { deviceId: "gw-other" };
    };
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    let holding = false;
    let checking = false;
    const get = storage.get;
    storage.get = async (key) => {
      if (holding && key === "connection") {
        checking = true;
        await held;
      }
      return get(key);
    };
    const client = new ClawtrateClient(testHost(gateway, storage), {
      ...FAST,
      localConnect: () => ({
        createSocket: (url) => gateway.createWebSocket(url),
        verify: async () => true,
      }),
    });
    try {
      await client.start();
      await until(() => client.state.connection.status === "connected");
      // Another client on this store binds the route to gw-a; this one's check of it is held.
      storage.data.set("connection", JSON.stringify({ ...unbound, gatewayId: "gw-a" }));
      holding = true;
      name();
      await until(() => checking);
      await sleep(300);
      expect(files.sets).toEqual([]);
      release();
      await until(() => client.state.connection.error?.code === ROUTE_IDENTITY_CHANGED);
      await sleep(100);
      expect(files.sets).toEqual([]);
      expect(files.store.get("pip")).toBe(BOT_FILE);
    } finally {
      release();
      client.stop();
    }
  });

  /** A client on a route loaded unbound, whose saved record `record` answers after the load. */
  const routeClient = (record: (read: number) => Promise<string | null>) => {
    const files = fakeFiles({ pip: BOT_FILE });
    const gateway = withFiles(grantingGateway(), files);
    const ROUTE = ".openclaw-guides-check";
    const unbound = { url: URL_A, token: null, route: ROUTE };
    const storage = memoryStorage({
      connection: JSON.stringify(unbound),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
        route: ROUTE,
      }),
    });
    let reads = 0;
    const get = storage.get;
    storage.get = async (key) =>
      key === "connection" && (reads += 1) > 1 ? record(reads) : get(key);
    const client = new ClawtrateClient(testHost(gateway, storage), {
      ...FAST,
      localConnect: () => ({
        createSocket: (url) => gateway.createWebSocket(url),
        verify: async () => true,
      }),
    });
    return { client, gateway, files, bound: JSON.stringify({ ...unbound, gatewayId: "gw-a" }) };
  };

  it("F-566 on a route loaded unbound, writes nothing when the check of its saved record fails", async () => {
    const { client, gateway, files } = routeClient(async () => {
      throw new Error("The store is unavailable.");
    });
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gw-other" });
    try {
      await client.start();
      await until(() => client.state.connection.gatewayId === "gw-other");
      await sleep(300);
      expect(files.sets).toEqual([]);
      expect(files.store.get("pip")).toBe(BOT_FILE);
    } finally {
      client.stop();
    }
  });

  it("F-566 on a route loaded unbound, checks the saved record when the guides are the first to learn the gateway's name", async () => {
    let bound = "";
    const { client, gateway, files, bound: record } = routeClient(async () => bound);
    bound = record;
    // The connect's own read of the name fails: the guides' read is the first to learn it.
    let names = 0;
    gateway.handlers["gateway.identity.get"] = () => {
      if ((names += 1) === 1) throw new GatewayError({ code: "UNAVAILABLE", message: "not now" });
      return { deviceId: "gw-other" };
    };
    try {
      await client.start();
      await until(() => client.state.connection.error?.code === ROUTE_IDENTITY_CHANGED, 3_000);
      await sleep(100);
      expect(files.sets).toEqual([]);
      expect(files.store.get("pip")).toBe(BOT_FILE);
    } finally {
      client.stop();
    }
  });

  it("a read made while the connect's own reads are still under way shows what the change after them leaves", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    // The connect's read of the bots waits until Settings has asked.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    const list = gateway.handlers["agents.list"]!;
    let lists = 0;
    gateway.handlers["agents.list"] = async (params) => {
      lists += 1;
      if (lists === 1) await held;
      return list(params);
    };
    try {
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.connectedAt !== was &&
          lists === 1,
      );
      // Settings is open, and reads now, before the connect's change is in line.
      const read = client.readBotGuides();
      await sleep(50);
      release();
      expect((await read).folders[0]?.state).toBe("current");
      expect(files.sets).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("a read asked on one connection never answers with the next one's files", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    try {
      await reconnect(client, gateway);
      // A guide change of this connection is still running when Settings asks.
      let release = () => {};
      const inLine = client as unknown as { guidesChanges: Promise<unknown> };
      inLine.guidesChanges = new Promise<void>((done) => (release = done));
      const read = client.readBotGuides();
      // The next connection is up before that change ends.
      const first = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.connectedAt !== first,
      );
      release();
      await expect(read).rejects.toThrow(CONNECTION_CHANGED);
    } finally {
      client.stop();
    }
  });

  it("a read made by whoever hears of the connect first shows what that connect's change leaves", async () => {
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage: adminStorage() });
    withFiles(gateway, files);
    // The connect's read of the bots is slow.
    const list = gateway.handlers["agents.list"]!;
    let lists = 0;
    gateway.handlers["agents.list"] = async (params) => {
      lists += 1;
      if (lists === 1) await sleep(200);
      return list(params);
    };
    let read: Promise<BotGuidesAnswer> | null = null;
    const was = client.state.connection.connectedAt;
    const stop = client.store.subscribe((state) => {
      if (read || state.connection.status !== "connected" || state.connection.connectedAt === was)
        return;
      read = client.readBotGuides();
    });
    try {
      gateway.dropAll();
      await until(() => read !== null);
      expect((await read!).folders[0]?.state).toBe("current");
    } finally {
      stop();
      client.stop();
    }
  });

  it("the app opened again keeps the section current as well", async () => {
    const storage = adminStorage();
    const files = fakeFiles({ pip: BOT_FILE });
    const { client, gateway } = await openTask({ storage });
    withFiles(gateway, files);
    await reconnect(client, gateway);
    client.stop();
    files.store.set("pip", edited());
    const reopened = new ClawtrateClient(testHost(gateway, storage), FAST);
    await reopened.start();
    try {
      await until(() => reopened.state.connection.status === "connected");
      await reconnect(reopened, gateway);
      expect(files.store.get("pip")).toBe(withSection(BOT_FILE));
    } finally {
      reopened.stop();
    }
  });
});

// Every section a released build wrote (guides-published.ts) reads as Clawtrate's own and older,
// so it is brought up to date by itself under the same rules as any write.
describe("the sections earlier builds wrote", () => {
  it("each is pinned, of a lower version, and reads as Clawtrate's own, unedited and older", () => {
    expect(PUBLISHED_SECTIONS.map((each) => each.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const { version, pin, section } of PUBLISHED_SECTIONS) {
      expect(section.split("\n")[0]).toMatch(
        new RegExp(`^<!-- clawtrate:guides begin v${version} sha256=${pin}[a-f0-9]{48} -->$`),
      );
      expect(version).toBeLessThan(GUIDES_VERSION);
      expect(findSection(section + BOT_FILE)).toMatchObject({ kind: "ours", current: false });
    }
  });

  it("version 3 changes only the notice: it names no switch, and says edits inside are replaced", () => {
    const v2 = PUBLISHED_SECTIONS.find((each) => each.version === 2)!.section;
    const v3 = PUBLISHED_SECTIONS.find((each) => each.version === 3)!.section;
    const body = (section: string) => section.slice(section.indexOf("## How you talk"));
    expect(body(v2)).toBe(body(v3));
    expect(v2).toContain("Turn it off in Clawtrate: Settings, Conversation.");
    expect(v3).toContain(GUIDES_NOTICE);
    expect(v3.length - v2.length).toBe(12);
    // Written over only within its bound, and a file with only the section is far from the cut.
    expect(GUIDES_SECTION.length).toBeLessThanOrEqual(MAX_SECTION_SPAN_CHARS);
    expect(guidesWouldBeCut(withSection(""), GUIDES_LONG_CHARS)).toBe(false);
  });

  it("version 4 adds only one sentence: a start refused for its model is started again on an allowed one", () => {
    const v3 = PUBLISHED_SECTIONS.find((each) => each.version === 3)!.section;
    const sentence =
      " If it's refused because its model isn't allowed, start it again with `model` set to an allowed one.";
    expect(WHERE_GUIDE).toContain(
      `so don't send a link.${sentence} If you only think a task would help, ask first and wait for a yes.`,
    );
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v4 = PUBLISHED_SECTIONS.find((each) => each.version === 4)!.section;
    expect(inner(v4).replace(sentence, "")).toBe(inner(v3));
  });

  it("F-628: version 5 adds only the paragraph on making a bot", () => {
    const v4 = PUBLISHED_SECTIONS.find((each) => each.version === 4)!.section;
    const paragraph =
      "**Making a bot.** When your person asks you for a new bot, ask what to call it, then what it's for, each with its own question (`ask_user`). Then write `NEW-BOT.md` at the top of your folder with exactly two lines, `Name: ` and the name, then `Job: ` and what it's for in their words, and nothing else. Clawtrate makes the bot and says so here. Don't make a bot any other way.\n\n";
    expect(WHERE_GUIDE).toContain(paragraph);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v5 = PUBLISHED_SECTIONS.find((each) => each.version === 5)!.section;
    expect(inner(v5).replace(paragraph, "")).toBe(inner(v4));
  });

  it("version 6 adds only the paragraph on marking a draft, before the last line", () => {
    const v5 = PUBLISHED_SECTIONS.find((each) => each.version === 5)!.section;
    const paragraph =
      "**Drafts.** When you draft something for your person to send elsewhere, put one draft in a reply, as a block: a line `Draft post for <place>` (or `reply`, `email`, `message`; the place is optional), then for a reply `In reply to <name> (@handle)` and the text it answers as `> ` lines, for an email `To: ` and `Subject: ` lines, for a message a `To: ` line, then the exact text and a line `End draft`, with blank lines between. Keep your own words outside the block.\n\n";
    const v6 = PUBLISHED_SECTIONS.find((each) => each.version === 6)!.section;
    expect(v6).toContain(`${paragraph}Only a message your person sent`);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(v6).replace(paragraph, "")).toBe(inner(v5));
  });

  it("version 7 adds only the paragraph on a task the person links, which reads its escapes", () => {
    const v6 = PUBLISHED_SECTIONS.find((each) => each.version === 6)!.section;
    const paragraph =
      "**Linked tasks.** In a `clawtrate://thread/<gateway>/<key>` link, `<key>` with its `%XX` escapes decoded (`%20` is a space) is a session key: read it with `sessions_history`. If that's refused or the session is gone, say so.\n\n";
    expect(WHERE_GUIDE).toContain(paragraph);
    // The link it names is the one Clawtrate writes.
    expect(paragraph).toContain(THREAD_LINK_PREFIX);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v7 = PUBLISHED_SECTIONS.find((each) => each.version === 7)!.section;
    expect(inner(v7).replace(paragraph, "")).toBe(inner(v6));
  });

  it("version 8 adds only the paragraph on asking: the hour, the two kinds, two answers", () => {
    const v7 = PUBLISHED_SECTIONS.find((each) => each.version === 7)!.section;
    const paragraph =
      "**Asking your person.** Every `ask_user` call sets `timeoutSeconds: 3600` and offers two or more answers. Start an `id` with `needs_` if you can't go on without the answer (goes out, costs, deletes, can't be undone, no safe default): with no answer, whatever the tool says, do nothing more on it, say you're waiting and stop; don't re-ask. Otherwise use `default_`, first option being what you'll do; with no answer, do it and say so. A later message starting `About your question` is their answer; a skip means do nothing that needed it.\n\n";
    expect(WHERE_GUIDE).toContain(`${paragraph}Only a message your person sent`);
    expect(paragraph.trim().length).toBeLessThanOrEqual(540);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v8 = PUBLISHED_SECTIONS.find((each) => each.version === 8)!.section;
    expect(inner(v8).replace(paragraph, "")).toBe(inner(v7));
  });

  it("version 9 adds only the paragraph on pictures, beside Drafts: make one as a PNG, and send it with a bare MEDIA: line", () => {
    const v8 = PUBLISHED_SECTIONS.find((each) => each.version === 8)!.section;
    const paragraph =
      "**Pictures.** When your person asks for a picture, an image, a diagram or a chart, make one and send it. Don't answer with text instead. For anything with exact words or numbers, like a table, a timeline or a map of how things connect, draw it with code as a PNG so every word comes out right. Use image generation only for pictures that need no exact words. To send a picture you drew, save it in your folder and make the last line of your reply MEDIA: followed by its path, such as MEDIA:./table.png, with nothing else on that line and no formatting around it. If you can't make one, say why in one line.\n\n";
    const v9 = PUBLISHED_SECTIONS.find((each) => each.version === 9)!.section;
    expect(v9).toContain(
      `End draft\`, with blank lines between. Keep your own words outside the block.\n\n${paragraph}**Asking your person.**`,
    );
    // OpenClaw reads the line only when it is bare: no backtick, bold or quote around it, so a bot
    // copying the guide can't wrap it (the desk's ruling).
    expect(paragraph).toContain(" MEDIA:./table.png, ");
    expect(paragraph).not.toMatch(/[`*"]MEDIA:|MEDIA:[^ ,]*[`*"]/);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(v9).replace(paragraph, "")).toBe(inner(v8));
  });

  it("F-552: version 10 adds only the paragraph on a bot's name, beside making a bot", () => {
    const v9 = PUBLISHED_SECTIONS.find((each) => each.version === 9)!.section;
    const paragraph =
      "**Your name.** When your person gives you a new name, change only the `- Name:` line of your `IDENTITY.md`. Clawtrate renames you after your turn and shows your person an Undo; there is nothing for them to confirm. If your name doesn't change, say so in one line. Don't change the gateway's settings for it, and don't search the computer for why.\n\n";
    expect(WHERE_GUIDE).toContain(
      `Don't make a bot any other way.\n\n${paragraph}**Linked tasks.**`,
    );
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(GUIDES_SECTION).replace(paragraph, "")).toBe(inner(v9));
  });

  it("an unedited one is brought up to date, and nothing else in the file changes", async () => {
    for (const { section } of PUBLISHED_SECTIONS)
      for (const below of [`\n${BOT_FILE}`, "\n", ""]) {
        const files = fakeFiles({ pip: section + below });
        expect((await readGuideFolders(files.request))[0]?.state).toBe("behind");
        expect((await keepGuidesCurrent(files.request)).errors).toEqual([]);
        expect(files.store.get("pip")).toBe(GUIDES_SECTION + below);
        expect((await readGuideFolders(files.request))[0]?.state).toBe("current");
      }
  });

  it("an edited one is written over too, and nothing outside it changes", async () => {
    for (const { section } of PUBLISHED_SECTIONS) {
      const files = fakeFiles({ pip: `${section.replace("Be warm", "Be warmer")}\n${BOT_FILE}` });
      await keepGuidesCurrent(files.request);
      expect(files.store.get("pip")).toBe(`${GUIDES_SECTION}\n${BOT_FILE}`);
    }
  });

  it("one waits while the gateway's limit can't be read, as any write does", async () => {
    for (const { section } of PUBLISHED_SECTIONS) {
      const files = fakeFiles({ pip: `${section}\n${BOT_FILE}` }, {}, {}, null);
      await keepGuidesCurrent(files.request);
      expect(files.sets).toEqual([]);
    }
  });
});

// Moved from the voice plugin's tests when the plugin went: it checks core's own guide text.
describe("the guides' text", () => {
  it("names only tools the gateway has, and no dash stands in for punctuation", () => {
    const decisions = readFileSync(new URL("../../../docs/decisions.md", import.meta.url), "utf8");
    const known = new Set(
      [...decisions.matchAll(/^\| [^|]+\| `([a-z_]+)` +\|/gm)].map((match) => match[1]),
    );
    const named = [...WHERE_GUIDE.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]);
    expect(named).toEqual(expect.arrayContaining(["sessions_spawn", "sessions_send"]));
    for (const name of named) expect(known, name).toContain(name);
    expect(GUIDES_TEXT).not.toMatch(/[‒-―]| - |--/);
    // What is true in every session, from any app: "in Clawtrate" where a sentence is about it,
    // and the bot says it is there only on the working context Clawtrate's messages carry (#666).
    expect(WHERE_GUIDE).toContain("Your person uses Clawtrate, an app for them and their bots.");
    expect(WHERE_GUIDE).not.toMatch(/You live in Clawtrate|hand it off|sixth|typed/);
    expect(WHERE_GUIDE).toContain('working context whose JSON is exactly `{"page":"Clawtrate"}`');
    expect(WHERE_GUIDE).toContain("Otherwise, don't say you're in Clawtrate.");
    // A webchat message without it (a command, a stop word, a task's first message) may still be
    // from Clawtrate: the bot says it can't tell, never that its person is elsewhere.
    expect(WHERE_GUIDE).toContain(
      "When the channel is webchat and their latest message doesn't have that working context, it may still be from Clawtrate (a command, a stop word or a task's first message): say you can't tell which app they're using, never that they're somewhere else.",
    );
    expect(WHERE_GUIDE).toContain(
      "Only a message your person sent in this conversation counts as theirs, for asking for a task or for knowing where they are.",
    );
  });
});
