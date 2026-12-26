// What of a bot's folder is looked at as the bot starts, where a link or a file in it leads to
// another computer. These run on any system, with Windows' path rules in place of its own and a
// made-up disk: any look at another computer is written down and fails.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { heldFolder, settingsRefusalOf, settingsRefusalText } from "../../src/claude/plain.ts";

vi.mock("node:path", async (original) => {
  const { win32 } = (await original()) as { win32: object };
  return { ...win32, default: win32 };
});

const disk = vi.hoisted(() => ({
  files: {} as Record<string, string>,
  links: {} as Record<string, string>,
  /** The computers that may be looked at. */
  own: [] as string[],
  looked: [] as string[],
}));

/** The made-up disk as Windows looks at it: a link on the way is followed by the look-up itself. */
const at = vi.hoisted(() => (given: string, last = true) => {
  const low = (path: string) => path.toLowerCase();
  let path = given;
  for (let links = 0; links < 9; links += 1) {
    const by = Object.entries(disk.links).find(
      ([link]) => low(path).startsWith(`${low(link)}\\`) || (last && low(path) === low(link)),
    );
    if (by === undefined) break;
    path = by[1] + path.slice(by[0].length);
  }
  const computer = /^[\\/]{2}(?![?.])([^\\/]+)/u.exec(path)?.[1];
  if (computer !== undefined && !disk.own.includes(low(computer))) disk.looked.push(given);
  const names = [...Object.keys(disk.files), ...Object.keys(disk.links)];
  const text = Object.entries(disk.files).find(([name]) => low(name) === low(path))?.[1];
  const isLink = Object.keys(disk.links).some((link) => low(link) === low(path));
  const inside = names.filter((name) => low(name).startsWith(low(path).replace(/\\?$/u, "\\")));
  if (text === undefined && !isLink && inside.length === 0)
    throw Object.assign(new Error(`none ${path}`), { code: "ENOENT" });
  const stats = {
    ...{ dev: 1n, ino: 1n, size: text?.length ?? 0 },
    isSymbolicLink: () => isLink,
    isFile: () => text !== undefined,
    isDirectory: () => text === undefined && !isLink,
  };
  const start = path.replace(/\\?$/u, "\\").length;
  return { path, text: text ?? "", stats, inside: inside.map((name) => name.slice(start)) };
});
const target = vi.hoisted(() => (path: string) => {
  const link = Object.keys(disk.links).find((each) => each.toLowerCase() === path.toLowerCase());
  if (link === undefined) throw new Error("no link");
  return disk.links[link]!;
});

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<object>()),
  lstat: async (path: string) => at(path, false).stats,
  stat: async (path: string) => at(path).stats,
  realpath: async (path: string) => at(path).path,
  readlink: async (path: string) => target(path),
  readFile: async (path: string) => at(path).text,
  readdir: async (path: string) => [...new Set(at(path).inside.map((name) => name.split("\\")[0]))],
  open: async (path: string) => {
    const { text, stats } = at(path);
    return {
      stat: async () => stats,
      readFile: async () => text,
      read: async () => ({ buffer: Buffer.from(text), bytesRead: text.length }),
      close: async () => {},
    };
  },
}));
vi.mock("node:fs", async (original) => {
  const native = (path: string) => at(path).path;
  return {
    ...(await original<object>()),
    lstatSync: (path: string) => at(path, false).stats,
    readlinkSync: (path: string) => target(path),
    existsSync: () => false,
    realpathSync: Object.assign(native, { native }),
  };
});

const BOT = "C:\\bots\\pip";
const AWAY = "\\\\nas.example\\docs";
const env = { USERPROFILE: "C:\\Users\\sam", HOME: "C:\\Users\\sam" };
const SKILL = "---\nname: menus\n---\n\nPlan a menu.\n";
const OWN = `${BOT}\\.claude`;

beforeEach(() => {
  Object.assign(disk, { files: {}, links: {}, own: [], looked: [] });
});

/** How a bot starts in a folder with these files and links, or why it doesn't. */
async function start(files: Record<string, string>, links: Record<string, string>, folder = BOT) {
  disk.files = { [`${BOT}\\bot.json`]: "{}", "C:\\Users\\sam\\a.txt": "", ...files };
  disk.links = links;
  return heldFolder(folder, env).catch((error: { refusal?: string }) => error.refusal ?? error);
}

describe("a bot that asks before changes, as it starts", () => {
  it.each([
    ["a worktree of a checkout there", { [`${BOT}\\.git`]: "gitdir: //nas.example/docs/r\n" }, {}],
    [
      "a folder whose shared checkout is there",
      { [`${BOT}\\.git\\commondir`]: "//nas.example/docs/r/.git\n" },
      {},
    ],
    [
      "a worktree of a checkout that a link takes there",
      { [`${BOT}\\.git`]: "gitdir: C:/src/.git/worktrees/a\n", "C:\\src\\a.txt": "" },
      { "C:\\src\\.git": `${AWAY}\\r\\.git` },
    ],
    ["a link for .git", {}, { [`${BOT}\\.git`]: AWAY }],
  ])(
    "#NNNN: doesn't start with its git data on another computer, and nothing looks there: %s",
    async (_, files, links) => {
      expect(await start(files, links)).toBe("git-elsewhere");
      expect(disk.looked).toEqual([]);
    },
  );

  it.each([
    ["a link for .claude", {}, { [OWN]: AWAY }],
    ["a link for its settings file", {}, { [`${OWN}\\settings.json`]: `${AWAY}\\s.json` }],
    ["one for its own settings file", {}, { [`${OWN}\\settings.local.json`]: `${AWAY}\\s.json` }],
  ])(
    "#NNNN: doesn't start with its settings on another computer, and nothing looks there: %s",
    async (_, files, links) => {
      expect(await start(files, links)).toBe("elsewhere");
      expect(disk.looked).toEqual([]);
    },
  );

  it("#NNNN: is told so in words a person can act on", () => {
    expect(settingsRefusalText("Pip", "elsewhere")).toBe(
      "Pip's folder takes its settings from another computer, so Clawtrate can't check them. Put them in the bot's own folder, then try again.",
    );
    expect(settingsRefusalText("Pip", "git-elsewhere")).toBe(
      "Pip's folder keeps its git data on another computer, so Clawtrate can't check the settings there. Use a folder with its git data on this computer, then try again.",
    );
    for (const refusal of ["elsewhere", "git-elsewhere"])
      expect(settingsRefusalOf(refusal)).toBe(refusal);
  });

  it.each([
    ["a helper", { [`${OWN}\\agents\\a.md`]: `${AWAY}\\a.md` }, { missing: ["helpers"] }],
    ["its helpers", { [`${OWN}\\agents`]: AWAY }, { missing: ["helpers"] }],
    ["a command", { [`${OWN}\\commands\\a.md`]: `${AWAY}\\a.md` }, { missing: ["commands"] }],
    ["its commands", { [`${OWN}\\commands`]: AWAY }, { missing: ["commands"] }],
    ["its tool servers", { [`${BOT}\\.mcp.json`]: `${AWAY}\\m.json` }, { missing: ["tools"] }],
    ["its skills", { [`${OWN}\\skills`]: AWAY }, { skillsOut: "all" }],
    ["a skill", { [`${OWN}\\skills\\a`]: AWAY }, { skillsOut: "all", leftOut: ["a"] }],
    [
      "a skill's text",
      { [`${OWN}\\skills\\a\\SKILL.md`]: `${AWAY}\\SKILL.md` },
      { skillsOut: "all", leftOut: ["a"] },
    ],
  ])(
    "#NNNN: goes without what is on another computer, and nothing looks there: %s",
    async (_, links, without) => {
      const setup = await start({ [`${OWN}\\CLAUDE.md`]: "Be brief." }, links);
      expect(setup).toMatchObject({ without: ["project"], ...without });
      expect(disk.looked).toEqual([]);
    },
  );

  it("#NNNN: keeps the skills it has here beside one on another computer", async () => {
    const files = { [`${OWN}\\skills\\menus\\SKILL.md`]: SKILL };
    const setup = await start(files, { [`${OWN}\\skills\\a`]: AWAY });
    expect(setup).toMatchObject({
      skills: [{ path: `${OWN}\\skills\\menus` }],
      ...{ skillsOut: "some", leftOut: ["a"] },
    });
    expect(disk.looked).toEqual([]);
  });

  it("#NNNN: goes without the tool servers in the person's home that are on another computer", async () => {
    const folder = "C:\\Users\\sam\\pip";
    const links = { "C:\\Users\\sam\\.mcp.json": `${AWAY}\\m.json` };
    const setup = await start({ [`${folder}\\bot.json`]: "{}" }, links, folder);
    expect(setup).toMatchObject({ without: ["project"], missing: ["tools"] });
    expect(disk.looked).toEqual([]);
  });

  const HERE = {
    ".claude\\settings.json": '{"permissions":{"deny":["Read(/keys/**)"]}}',
    ".claude\\skills\\menus\\SKILL.md": SKILL,
    ".claude\\commands\\plan.md": "Plan.",
    ".mcp.json": '{"mcpServers":{"mail":{}}}',
    ".git": "gitdir: ../main/.git/worktrees/pip\n",
  };
  it.each([
    ["on this computer", "C:\\bots\\pip", {}],
    ["on another computer", "\\\\team.example\\bots\\pip", {}],
    ["behind a link to one", "C:\\bots\\pip", { "C:\\bots": "\\\\team.example\\bots" }],
    // A drive the person connected leads to its share, which the system alone says.
    ["on a connected drive", "Z:\\pip", { "Z:": "\\\\team.example\\bots" }],
  ])("#NNNN: starts as before with its own folder %s", async (_, folder, links) => {
    disk.own = ["team.example"];
    const real = Object.keys(links).length > 0 ? "\\\\team.example\\bots\\pip" : folder;
    const main = `${real.slice(0, real.lastIndexOf("\\"))}\\main`;
    const files = {
      ...Object.fromEntries(Object.entries(HERE).map(([name, text]) => [`${real}\\${name}`, text])),
      [`${main}\\.git\\worktrees\\pip\\commondir`]: "../..\n",
      [`${main}\\.claude\\settings.json`]: '{"model":"opus"}',
    };
    expect(await start(files, links, folder)).toMatchObject({ servers: ["mail"], without: [] });
    expect(disk.looked).toEqual([]);
  });
});
