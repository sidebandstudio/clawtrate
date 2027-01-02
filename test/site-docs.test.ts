// The docs page at clawtrate.dev/docs/ is one hand-kept page. These hold what its script and its
// readers rely on: every link inside the page lands somewhere, the rail lists exactly the
// chapters and sections the page has, each picture exists in both themes, and the install
// commands are the home page's.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DOCS = new URL("../site/docs/", import.meta.url);
const page = readFileSync(new URL("index.html", DOCS), "utf8");
const home = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");

/** Every value of one attribute, in page order. */
const values = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

/** The opening tags that carry a class, with their attributes on one line. */
const tags = (className: string) =>
  [...page.matchAll(/<[a-z0-9]+\b[^>]*>/g)]
    .map((match) => match[0].replace(/\s+/g, " "))
    .filter((tag) => new RegExp(`class="[^"]*\\b${className}\\b[^"]*"`).test(tag));

const idOf = (tag: string) => /\sid="([^"]*)"/.exec(tag)?.[1];

describe("the docs page (site/docs/index.html)", () => {
  const ids = values(page, "id");

  it("gives every id once", () => {
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("#3724: the iPhone invitation and pairing guide are reachable from the download paths", () => {
    const invite = "https://testflight.apple.com/join/eHGeScRV";
    const read = (path: string) => readFileSync(new URL(path, DOCS), "utf8");
    for (const path of [
      "../index.html",
      "../download/mac/index.html",
      "../pricing/index.html",
      "../integrations/index.html",
      "../use-cases/index.html",
      "../privacy/index.html",
      "../404.html",
      "index.html",
    ]) {
      const html = read(path);
      expect(values(html.match(/<header\b[\s\S]*?<\/header>/)?.[0] ?? "", "href"), path).toContain(
        invite,
      );
      expect(values(html.replace(/<header\b[\s\S]*?<\/header>/, ""), "href"), path).toContain(
        invite,
      );
    }
    for (const path of ["../../README.md", "../llms.txt"]) {
      const text = read(path);
      expect(text, path).toContain(invite);
      expect(text, path).toContain("https://clawtrate.dev/docs/#iphone-beta");
    }
    const guide = page.match(/<section\b[^>]*id="iphone-beta"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(values(guide, "href")).toContain(invite);
    expect(guide).toMatch(/Connect a phone or computer[\s\S]*Make a code[\s\S]*Scan a setup code/);
    expect(values(home, "href")).toContain("docs/#iphone-beta");
  });

  it("#2112: every page says which sign-ins and keys stay behind when bots come over, and which keys can come", () => {
    const words = (path: string) =>
      readFileSync(new URL(path, DOCS), "utf8")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ");
    const said =
      "The sign-ins and keys that OpenClaw or Hermes keeps stay behind. " +
      "A key saved in a chat, note, routine or skill can come along.";
    const times = (path: string) => words(path).split(said).length - 1;
    // Under Bring your bots over and Sign-ins and keys; the answer on the home page, and its data.
    expect(times("index.html")).toBe(2);
    expect(times("../index.html")).toBe(2);
    expect(times("../llms.txt")).toBe(1);
    // A card on Hermes alone, which leads to the docs.
    expect(words("../integrations/index.html")).toContain(
      "The sign-ins and keys that Hermes keeps stay behind.",
    );
  });

  it("lands every link inside the page on something", () => {
    const inside = values(page, "href").filter((href) => href.startsWith("#"));
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.filter((href) => !ids.includes(href.slice(1)))).toEqual([]);
  });

  it("#4654: every link to a place on the page, old ones too, lands on one it has", () => {
    // The app builds one of its links from DOCS_URL.
    const link = "(docs/(index\\.html)?|DOCS_URL\\})#[A-Za-z0-9_-]+";
    const cwd = fileURLToPath(new URL("..", import.meta.url));
    const found = execFileSync("git", ["grep", "-hoIE", link], { cwd, encoding: "utf8" });
    const asked = [...new Set(found.match(/(?<=#).+/g))];
    expect(asked).toEqual(expect.arrayContaining(["troubleshooting", "watch-a-bot-s-computer"]));
    expect(asked.filter((id) => !ids.includes(id))).toEqual([]);
    // The script sends an old link on to today's nearest place.
    const script = readFileSync(new URL("docs.js", DOCS), "utf8");
    const table = /const MOVED = \{([^}]*)\}/.exec(script)![1]!;
    const moved = [...table.matchAll(/"?([a-z0-9-]+)"?: "([^"]+)"/g)];
    expect(moved).toHaveLength(table.trim().split("\n").length);
    expect(moved.filter(([, from]) => ids.includes(from!))).toEqual([]);
    expect(moved.filter(([, , to]) => !ids.includes(to!))).toEqual([]);
  });

  it("names what each tab, panel and labelled part points at", () => {
    for (const name of ["aria-controls", "aria-labelledby"])
      expect(
        values(page, name).filter((id) => !ids.includes(id)),
        name,
      ).toEqual([]);
  });

  it("lists in the rail exactly the chapters and sections the page has, in order", () => {
    const chapters = tags("chapter").filter((tag) => tag.startsWith("<article"));
    const sections = tags("sec").filter((tag) => tag.startsWith("<section"));
    expect(chapters.length).toBeGreaterThan(0);
    const rail = /<nav\b[^>]*\bid="rail"[\s\S]*?<\/nav>/.exec(page)![0];
    expect(values(rail, "data-chapter")).toEqual(chapters.map(idOf));
    const railLinks = values(rail, "href").map((href) => href.slice(1));
    const inRail = (id: string | undefined) => railLinks.includes(id!);
    expect(chapters.map(idOf).filter((id) => !inRail(id))).toEqual([]);
    expect(railLinks.filter((id) => !chapters.map(idOf).includes(id))).toEqual(sections.map(idOf));
  });

  it("has each picture in both themes, and no picture nothing shows", () => {
    const shown = [...new Set(values(page, "src").filter((src) => src.startsWith("shots/")))];
    expect(shown.length).toBeGreaterThan(0);
    for (const src of shown) expect(existsSync(new URL(src, DOCS)), src).toBe(true);
    const scenes = new Set(shown.map((src) => src.replace(/-(dark|light)\.webp$/, "")));
    for (const scene of scenes) {
      expect(shown, scene).toContain(`${scene}-dark.webp`);
      expect(shown, scene).toContain(`${scene}-light.webp`);
    }
    const kept = readdirSync(new URL("shots/", DOCS)).map((file) => `shots/${file}`);
    expect(kept.filter((file) => !shown.includes(file))).toEqual([]);
  });

  it("describes every picture", () => {
    const pictures = [...page.matchAll(/<img\b[^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => /\ssrc="shots\//.test(tag));
    // Prettier writes an attribute that holds a double quote in single quotes.
    expect(pictures.filter((tag) => !/\salt=(?:"[^"]{12,}"|'[^']{12,}')/.test(tag))).toEqual([]);
  });

  it("gives the Mac download page's install commands", () => {
    const download = readFileSync(new URL("../download/mac/index.html", DOCS), "utf8");
    for (const command of [
      "brew install --cask sidebandstudio/tap/clawtrate",
      "curl -fsSL https://clawtrate.dev/install.sh | sh",
    ]) {
      expect(download.replace(/<\/code\s+>/g, "</code>")).toContain(`<code>${command}</code>`);
      expect(page).toContain(`<code>${command}</code>`);
    }
  });

  it("asks its Claws only for poses the site draws", () => {
    // claw-draw.js draws these and no others; a Claw sent to any other pose shows nothing.
    const draw = readFileSync(new URL("../site/claw-draw.js", import.meta.url), "utf8");
    const poses = JSON.parse(/const POSES = (\[[^\]]*\]);/.exec(draw)![1]!) as string[];
    const asked = [
      ...values(page, "data-state"),
      ...values(page, "data-react"),
      ...values(page, "data-moment").flatMap((moment) =>
        moment.split(" ").map((step) => step.split(":")[0]!),
      ),
    ];
    expect(asked.length).toBeGreaterThan(0);
    expect([...new Set(asked)].filter((pose) => !poses.includes(pose))).toEqual([]);
  });

  it("holds no template token, so the Site workflow deploys it as written", () => {
    expect(page).not.toMatch(/__CLAWTRATE_[A-Z0-9_]+__/);
  });

  it("is linked from the home page and the download page", () => {
    expect(values(home, "href")).toContain("docs/");
    const download = readFileSync(
      new URL("../site/download/mac/index.html", import.meta.url),
      "utf8",
    );
    expect(values(download, "href")).toContain("../../docs/");
  });
});

it("#3664: the current Mac guide names the four jobs, their limits and the sample prompts", () => {
  const chapter = page.split('id="make-a-bot"')[1]!.split("</section>")[0]!;
  const jobs = home.split('id="jobs"')[1]!.split("</section>")[0]!;
  const names = [...jobs.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1]);
  expect(names).toHaveLength(4);
  for (const name of names) expect(chapter).toContain(`<b>${name}</b>`);
  expect(chapter).toContain("Write my own");
  expect(chapter).toContain("You can leave the job blank for your first bot.");
  expect(chapter.replace(/\s+/g, " ")).toContain(
    "doesn’t connect your email or calendar, and doesn’t schedule a routine.",
  );
  expect(chapter).toContain('href="../#jobs"');
});

it("#4005: the install chapter sends Windows readers to the Windows download page and says it is unsigned", () => {
  // The section before the Mac install section, whose own opening tag ends `before`.
  const before = page.split('id="install-the-mac-beta"')[0]!;
  const ahead = before.slice(0, before.lastIndexOf("<section"));
  const words = ahead.slice(ahead.lastIndexOf("<section")).replace(/\s+/g, " ");
  expect(words).not.toContain("Windows builds are not published yet.");
  expect(words).toContain('<a href="../download/windows/">the Windows download page</a>');
  expect(words).toContain("It isn't signed yet");
  expect(existsSync(new URL("../download/windows/index.html", DOCS))).toBe(true);
});

it("#4005: the docs and the Windows page say closing the window quits Clawtrate on Windows", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const windows = /<!-- windows-installer -->([\s\S]*?)<!-- \/windows-installer -->/.exec(
    page,
  )![1]!;
  expect(plain(windows)).toContain("On Windows, closing the window quits Clawtrate for now");
  const download = readFileSync(new URL("../download/windows/index.html", DOCS), "utf8");
  expect(plain(download)).toContain("Closing the window quits Clawtrate for now.");
});

it("#5730: the download page and the docs say to move Clawtrate to Applications, so it can update", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const download = readFileSync(new URL("../download/mac/index.html", DOCS), "utf8");
  // Right after the download button, and only there.
  const afterButton = download.split('data-arch="arm"')[1]!.split('class="build-for"')[0]!;
  expect(plain(afterButton)).toContain(
    "Open the zip, then drag Clawtrate to Applications before you open it. From Downloads it can't update itself.",
  );
  expect(plain(download)).not.toContain("drag the app into Applications");
  const updates = page.split('id="update-mac"')[1]!.split("</section>")[0]!;
  expect(plain(updates)).toContain(
    "If it says “Couldn’t install”, quit Clawtrate, drag it from Downloads to Applications and open it again. Your bots, chats and settings stay.",
  );
});

it("#6644: the Mac download page and the setup guide say OpenCode's free models need no plan", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const download = readFileSync(new URL("../download/mac/index.html", DOCS), "utf8");
  const plans = download.split('class="own-plan"')[1]!.split("</p>")[0]!;
  expect(plain(plans)).toContain(
    "a paid Claude plan, or any ChatGPT plan. OpenCode also has free models that don't need a plan.",
  );
  expect(plain(page)).toContain(
    "OpenCode. Choose Set up, then Use free models. You don’t need a plan for these.",
  );
});

it("the Mac guide says a new bot works without asking, and has Apps, then Bot teams, right after the daily work", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const section = (id: string) => page.split(` id="${id}"`)[1]!.split("</section>")[0]!;
  expect(plain(section("make-a-bot"))).toContain(
    "a new bot starts on Let it work without asking, so it can change or delete files and run commands on its computer without checking with you. Choose Ask me first if you want it to ask before changes.",
  );
  expect(section("make-a-bot")).toContain('<a href="#bot-teams">bot team</a>');
  const sections = tags("sec").map(idOf);
  const daily = sections.indexOf("daily-work");
  expect(sections.slice(daily + 1, daily + 3)).toEqual(["apps", "bot-teams"]);
  expect(plain(section("bot-teams"))).toContain(
    "Each bot keeps its own permissions; joining shares no logins, accounts, memory or other chats. In some team chats, though, any bot on the team may see the messages there, including details from your accounts.",
  );
});

it("the Mac guide says when a team routine can go on, and that closing Find keeps the chat where it is", () => {
  const plain = (id: string) =>
    page
      .split(` id="${id}"`)[1]!
      .split("</section>")[0]!
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ");
  const daily = plain("daily-work");
  expect(daily).toContain(
    "If its original chat is settled, choose Reopen original chat first. Reopening the chat doesn’t resume the routine.",
  );
  expect(daily).toContain(
    "An older team routine may also pause after an update if Clawtrate couldn’t confirm its team. Only then does its page offer Keep using this team.",
  );
  expect(plain("search")).toContain(
    "Closing Find doesn’t take you back to the line you were reading before.",
  );
});

it("#6986: the docs and the integrations page say pi changes files and runs commands without asking first", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  const start = page.split('id="local-engine"')[1]!.split("</section>")[0]!;
  expect(plain(start)).toContain("Start with Claude Code, Codex, OpenCode, Kiro or pi.");
  expect(plain(start)).toContain("pi changes files and runs commands without asking first.");
  expect(plain(start)).toContain("If you don’t see OpenCode, Kiro or pi, open More agents.");
  expect(plain(page)).toContain(
    "A bot on pi changes files and runs commands without asking, so it can’t have Ask before changes on.",
  );
  const integrations = readFileSync(new URL("../integrations/index.html", DOCS), "utf8");
  const panel = integrations.split('id="provider-pi"')[1]!.split("</div>")[0]!;
  expect(plain(panel)).toContain("type /login and choose a provider");
  expect(plain(panel)).toContain(
    "pi doesn’t ask before it changes files or runs commands, so a bot on pi can’t have Ask before changes on.",
  );
});
