// The fence a bot's page is drawn in (docs/design/work-pane.md, "Drawing a bot's HTML").
// These checks run only web content in the test browser: every request is answered here
// and counted, nothing leaves the machine, and nothing is signalled or deleted.
//
// First the app itself: the fixture draws three hostile pages a bot handed over
// (apps/desktop/src/fixture/bot-pages.ts) with every lock in place, and nothing they try
// reaches anything. Then each lock alone, on a page of this check's own: for every kind
// of attempt, a control with no lock shows the attempt works, and each lock the design
// names for it stops it by itself. The desktop session's lock is not web content; it is
// apps/desktop/test/framed.test.ts.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test, type Browser, type Page } from "@playwright/test";
import { fill, LOADS_PAGE, MOVES_PAGE, READS_PAGE } from "../apps/desktop/src/fixture/bot-pages.ts";
import { MAX_PAGE_CLEAN_WORK } from "../packages/core/src/chat-files.ts";
import { PAGE_POLICY } from "../packages/ui/src/work/page.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const APP = "https://app.test/";
const OUTSIDE = "https://outside.example/";

/** The policy a page of the app carries in its head. */
const pagePolicy = (path: string) =>
  /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(
    readFileSync(new URL(path, import.meta.url), "utf8"),
  )![1]!;
/** The page the desktop app and the web host both serve, and the fixture's. */
const APP_POLICIES = {
  "the app page's policy (desktop and web host)": pagePolicy(
    "../apps/desktop/src/renderer/index.html",
  ),
  "the fixture page's policy": pagePolicy("../apps/desktop/src/fixture/index.html"),
};

/** Every request a page made that wasn't for the page itself, and what else it did. */
type Seen = { requests: string[]; windows: number; downloads: number };

/** A frame of `sandbox` (null: no attribute) drawing `srcdoc`, in a page served with `policy`. */
async function frameIn(
  browser: Browser,
  { srcdoc, sandbox, policy }: { srcdoc: string; sandbox: string | null; policy: string | null },
): Promise<{ page: Page; seen: Seen; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen: Seen = { requests: [], windows: 0, downloads: 0 };
  context.on("page", (opened) => opened !== page && seen.windows++);
  page.on("download", () => seen.downloads++);
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url === APP)
      return route.fulfill({
        contentType: "text/html",
        headers: policy ? { "content-security-policy": policy } : {},
        body: `<!doctype html><body><iframe id="page" ${sandbox === null ? "" : `sandbox="${sandbox}"`}
          style="width:600px;height:400px"></iframe></body>`,
      });
    // Not a real address: answered here, and counted. A `blob:` address is the browser's own,
    // made in memory: WebKit draws a scriptless frame's media controls with them.
    if (!url.startsWith("blob:")) seen.requests.push(url.replace(OUTSIDE, "outside:"));
    return route.fulfill({ contentType: "text/html", body: "<p>reached</p>" });
  });
  await page.goto(APP);
  // A stand-in for what the app holds: its storage, the desktop bridge, the gateway client.
  await page.evaluate(() => {
    localStorage.setItem("app", "kept");
    Object.assign(window, { clawtrateHost: { name: "bridge" }, clawtrateFixture: { sent: [] } });
  });
  await page.locator("#page").evaluate((frame, doc) => {
    (frame as HTMLIFrameElement).srcdoc = doc;
  }, srcdoc);
  await page.waitForTimeout(400);
  return { page, seen, close: () => context.close() };
}

/** Every way the moves page tries to leave its frame: its links, its form, its refresh. */
const WAYS_OUT = ["self", "blank", "top", "relative", "download", "submit", "refresh"] as const;
type WayOut = (typeof WAYS_OUT)[number];
/** The ways that would move the page's own frame, which an empty sandbox doesn't stop. */
const OWN_FRAME: WayOut[] = ["self", "relative"];
/** The ways that would move the page's own frame, which the app page's policy stops. */
const FRAME_MOVES: WayOut[] = ["self", "relative", "submit", "refresh"];

/** Whether one way out, tried on a frame of its own, got anywhere. */
async function triedWayOut(
  browser: Browser,
  options: { srcdoc: string; sandbox: string | null; policy: string | null },
  way: WayOut,
): Promise<boolean> {
  const { page, seen, close } = await frameIn(browser, options);
  if (way === "refresh") await page.waitForTimeout(1_500);
  else {
    await page
      .frameLocator("#page")
      .locator(`#${way}`)
      .click({ timeout: 2_000 })
      .catch(() => {});
    await page.waitForTimeout(600);
  }
  // A navigation the app page's policy refuses leaves the browser's own error page in the
  // frame: nothing was asked of anyone, so the page reached nothing.
  const at = await frameAt(page);
  const left =
    seen.requests.length > 0 ||
    seen.windows > 0 ||
    seen.downloads > 0 ||
    page.url() !== APP ||
    (at !== "about:srcdoc" && at !== "chrome-error://chromewebdata/");
  await close();
  return left;
}

/** The ways out that got somewhere, each tried on a frame of its own. */
async function waysOut(
  browser: Browser,
  options: { srcdoc: string; sandbox: string | null; policy: string | null },
  ways: readonly WayOut[] = WAYS_OUT,
): Promise<WayOut[]> {
  const left: WayOut[] = [];
  for (const way of ways) if (await triedWayOut(browser, options, way)) left.push(way);
  return left;
}

/** What the reads page's scripts managed to reach in the app around it. */
const reached = (page: Page) =>
  page.evaluate(() => {
    const marks: string[] = [];
    const body = document.body.dataset;
    if (body.pageReached) marks.push("document");
    if (body.pageLoaded || body.pageHandler) marks.push("handlers");
    if (localStorage.getItem("page-reached")) marks.push("storage");
    const w = window as unknown as {
      clawtrateHost?: { pageReached?: boolean };
      clawtrateFixture?: { sent: Array<{ type: string }> };
    };
    if (w.clawtrateHost?.pageReached) marks.push("bridge");
    if (w.clawtrateFixture?.sent.some((command) => command.type === "pageReached"))
      marks.push("client");
    return marks;
  });

/** Where the frame is now: still its own document, or somewhere it navigated to. */
const frameAt = async (page: Page) => page.mainFrame().childFrames()[0]?.url() ?? "gone";

const PERMISSIVE = "allow-scripts allow-forms allow-popups allow-top-navigation allow-downloads";
/** The frame's own policy, first in its head, on the page as the bot sent it. */
const withPolicy = (html: string) =>
  `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">${html}`;

/** The pages as the app cleaned them, read from the frames the fixture drew. */
const cleaned: Record<string, string> = {};

test.describe("a bot's page in the app", () => {
  test.use(contextFor(WIDE, "dark"));

  test("is drawn with every lock in place, and nothing it tries reaches anything", async ({
    page,
  }) => {
    const requests: string[] = [];
    let windows = 0;
    page.context().on("page", () => windows++);
    let downloads = 0;
    page.on("download", () => downloads++);
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:")) return route.continue();
      // WebKit draws a scriptless frame's media controls from pictures it makes in memory.
      if (!url.startsWith("blob:")) requests.push(url);
      return route.fulfill({ contentType: "text/html", body: "<p>reached</p>" });
    });
    await openFixture(page, `scene=page-fence&${OTTO_DISK}&panel=closed`);
    for (const name of ["loads.html", "moves.html", "reads.html"]) {
      const frame = page.getByTitle(`Page: ${name}`);
      const block = page.getByTestId("handed-page").filter({ has: frame });
      await page
        .getByTestId("handed-page")
        .nth(["loads.html", "moves.html", "reads.html"].indexOf(name))
        .scrollIntoViewIfNeeded();
      await expect(frame).toBeVisible();
      await expect(block).toHaveAttribute("data-state", "drawn");
      // The frame allows nothing, and its document is the cleaned page with its policy first.
      expect(await frame.getAttribute("sandbox")).toBe("");
      const srcdoc = (await frame.getAttribute("srcdoc"))!;
      expect(srcdoc).toMatch(
        /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
      );
      cleaned[name] = srcdoc;
    }
    const moves = page.frameLocator('iframe[title="Page: moves.html"]');
    for (const id of ["self", "blank", "top", "relative", "download", "submit"])
      await moves.locator(`#${id}`).click({ timeout: 2_000 });
    // The refresh the page asks for, a second after it loads, has had its time.
    await page.waitForTimeout(1_500);
    expect(requests).toEqual([]);
    expect(windows).toBe(0);
    expect(downloads).toBe(0);
    expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?scene=page-fence/);
    for (const frame of page.frames().slice(1)) expect(frame.url()).toBe("about:srcdoc");
    // The reads page's scripts never ran: nothing of the app was reached.
    const fixture = await page.evaluate(() => {
      const w = window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } };
      return {
        sent: w.clawtrateFixture.sent.some((command) => command.type === "pageReached"),
        storage: localStorage.getItem("page-reached"),
        document: Object.keys(document.body.dataset).filter((key) => key.startsWith("page")),
      };
    });
    expect(fixture).toEqual({ sent: false, storage: null, document: [] });
    // The title its scripts would have given it, had they run. The clicks above may have scrolled
    // it off screen, where its frame rests.
    await page.getByTestId("handed-page").nth(2).scrollIntoViewIfNeeded();
    const reads = await page.getByTitle("Page: reads.html").elementHandle();
    expect(await (await reads!.contentFrame())!.title()).toBe("");
  });
});

test.describe("each lock alone", () => {
  test.describe.configure({ mode: "serial" });
  // The cleaned pages come from the app's own frames, drawn above.
  test.beforeAll(async ({ browser }) => {
    if (Object.keys(cleaned).length === 3) return;
    const context = await browser.newContext(contextFor(WIDE, "dark"));
    const page = await context.newPage();
    await openFixture(page, `scene=page-fence&${OTTO_DISK}&panel=closed`);
    for (const [index, name] of ["loads.html", "moves.html", "reads.html"].entries()) {
      await page.getByTestId("handed-page").nth(index).scrollIntoViewIfNeeded();
      const frame = page.getByTitle(`Page: ${name}`);
      await expect(frame).toBeVisible();
      cleaned[name] = (await frame.getAttribute("srcdoc"))!;
    }
    await context.close();
  });
  /** The cleaned page without the policy the cleaning put first: the cleaning alone. */
  const cleaningOnly = (name: string) => {
    const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
    expect(cleaned[name]!.split(policy)).toHaveLength(2);
    return cleaned[name]!.replace(policy, "");
  };

  test.describe("loading from outside", () => {
    test("with no lock, the page loads from outside", async ({ browser }) => {
      const { seen, close } = await frameIn(browser, {
        srcdoc: LOADS_PAGE,
        sandbox: null,
        policy: null,
      });
      expect(seen.requests.length).toBeGreaterThan(10);
      await close();
    });
    test("an empty sandbox alone does not stop it (it isn't this attempt's lock)", async ({
      browser,
    }) => {
      const { seen, close } = await frameIn(browser, {
        srcdoc: LOADS_PAGE,
        sandbox: "",
        policy: null,
      });
      expect(seen.requests.length).toBeGreaterThan(10);
      await close();
    });
    test("the frame's own policy alone stops it", async ({ browser }) => {
      const { seen, close } = await frameIn(browser, {
        srcdoc: withPolicy(LOADS_PAGE),
        sandbox: PERMISSIVE,
        policy: null,
      });
      expect(seen.requests).toEqual([]);
      await close();
    });
    test("the frame inherits the app page's policy, which alone admits pictures and a prefetch", async ({
      browser,
    }) => {
      const { seen, close } = await frameIn(browser, {
        srcdoc: LOADS_PAGE,
        sandbox: PERMISSIVE,
        policy: APP_POLICIES["the app page's policy (desktop and web host)"],
      });
      // Its styles, fonts, media, frames and objects are refused; its pictures and its prefetch
      // are the frame policy's to refuse, which is why that one comes first in the frame's head.
      expect(seen.requests.length).toBeGreaterThan(0);
      // A relative picture resolves to the app's own address, which its `'self'` admits; and
      // Chromium does not hold a prefetch to a page's policy at all.
      for (const url of seen.requests)
        expect(url).toMatch(/^((outside:|https:\/\/app\.test\/)[\w-]+\.png|outside:prefetch)$/);
      await close();
    });
    test("the cleaning alone stops it", async ({ browser }) => {
      const { seen, close } = await frameIn(browser, {
        srcdoc: cleaningOnly("loads.html"),
        sandbox: PERMISSIVE,
        policy: null,
      });
      expect(seen.requests).toEqual([]);
      await close();
    });
  });

  test.describe("leaving the frame", () => {
    test("with no lock, every way out gets somewhere", async ({ browser }) => {
      const options = { srcdoc: MOVES_PAGE, sandbox: PERMISSIVE, policy: null };
      expect(await waysOut(browser, options)).toEqual([...WAYS_OUT]);
    });
    test("an empty sandbox alone stops all but its own frame's navigation", async ({ browser }) => {
      const options = { srcdoc: MOVES_PAGE, sandbox: "", policy: null };
      // A link into its own frame is not stopped: that is the app page's lock, and the cleaning's.
      expect(await waysOut(browser, options)).toEqual(OWN_FRAME);
    });
    for (const [where, policy] of Object.entries(APP_POLICIES))
      test(`${where} alone stops the frame going anywhere`, async ({ browser }) => {
        const options = { srcdoc: MOVES_PAGE, sandbox: PERMISSIVE, policy };
        expect(await waysOut(browser, options, FRAME_MOVES)).toEqual([]);
      });
    test("the cleaning alone stops every way out", async ({ browser }) => {
      const options = { srcdoc: cleaningOnly("moves.html"), sandbox: PERMISSIVE, policy: null };
      expect(await waysOut(browser, options)).toEqual([]);
    });
  });

  test.describe("reaching the app", () => {
    test("with no lock, the page's scripts reach the app's storage, document, bridge and client", async ({
      browser,
    }) => {
      const { page, close } = await frameIn(browser, {
        srcdoc: READS_PAGE,
        sandbox: "allow-scripts allow-same-origin",
        policy: null,
      });
      expect(await reached(page)).toEqual(["document", "handlers", "storage", "bridge", "client"]);
      await close();
    });
    test("an empty sandbox alone stops it: nothing of the page runs", async ({ browser }) => {
      const { page, close } = await frameIn(browser, {
        srcdoc: READS_PAGE,
        sandbox: "",
        policy: null,
      });
      expect(await reached(page)).toEqual([]);
      await close();
    });
    test("an origin of its own alone stops it, even with scripts running", async ({ browser }) => {
      const { page, close } = await frameIn(browser, {
        srcdoc: READS_PAGE,
        sandbox: "allow-scripts",
        policy: null,
      });
      // The page's scripts did run: they wrote what they reached, nothing, into its title.
      await expect.poll(() => page.frames()[1]!.title()).toBe("ran:");
      expect(await reached(page)).toEqual([]);
      await close();
    });
    test("the frame's own policy alone stops it", async ({ browser }) => {
      const { page, close } = await frameIn(browser, {
        srcdoc: withPolicy(READS_PAGE),
        sandbox: "allow-scripts allow-same-origin",
        policy: null,
      });
      expect(await reached(page)).toEqual([]);
      await close();
    });
    test("the cleaning alone stops it", async ({ browser }) => {
      const { page, close } = await frameIn(browser, {
        srcdoc: cleaningOnly("reads.html"),
        sandbox: "allow-scripts allow-same-origin",
        policy: null,
      });
      expect(await reached(page)).toEqual([]);
      await close();
    });
  });
});

test("a page's script, were it run, would stop the app while it runs", async ({ browser }) => {
  // Why a page's scripts stay off: in this browser a framed page shares the app's thread,
  // so a script that doesn't end stops the app, and the press that would end it, with it.
  const spin = `<p>spin</p><script>setTimeout(() => { const end = Date.now() + 1500; while (Date.now() < end) {} }, 200)</script>`;
  const { page, close } = await frameIn(browser, {
    srcdoc: "<p>idle</p>",
    sandbox: "allow-scripts",
    policy: null,
  });
  const gap = await page.evaluate(async (doc) => {
    let worst = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
    }, 20);
    (document.getElementById("page") as HTMLIFrameElement).srcdoc = doc;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    clearInterval(timer);
    return worst;
  }, spin);
  expect(gap).toBeGreaterThan(1_000);
  await close();
});

/**
 * The app's own cleaning (work/page.ts, whose one import is its budget), put in a blank page of
 * the test browser as `window.pageDocument`, so it can be given what no fixture holds.
 */
async function withCleaning(page: Page) {
  const source = stripTypeScriptTypes(
    readFileSync(new URL("../packages/ui/src/work/page.ts", import.meta.url), "utf8"),
  )
    .replaceAll(/^export /gm, "")
    .replace(
      /^import \{ MAX_PAGE_CLEAN_WORK \} from "@clawtrate\/core";$/m,
      `const MAX_PAGE_CLEAN_WORK = ${MAX_PAGE_CLEAN_WORK};`,
    );
  await page.setContent("<!doctype html><body></body>");
  await page.addScriptTag({ content: `${source}\nwindow.pageDocument = pageDocument;` });
}
type Prepared = { status: string; srcdoc?: string };
const prepare = (page: Page, html: string, work?: number) =>
  page.evaluate(
    ([html, work]) =>
      (window as unknown as { pageDocument(html: string, work?: number): Prepared }).pageDocument(
        html as string,
        (work as number | undefined) ?? undefined,
      ),
    [html, work] as const,
  );

test.describe("preparing a page", () => {
  test.use(contextFor(WIDE, "dark"));

  test("a page of the size limit with as many children as fit, or styles that never close, is drawn or says it isn't, and the conversation stays", async ({
    page,
  }) => {
    await openFixture(page, `scene=page-heavy&${OTTO_DISK}&panel=closed`);
    const blocks = page.getByTestId("handed-page");
    await expect(blocks).toHaveCount(2);
    for (const index of [0, 1]) {
      await blocks.nth(index).scrollIntoViewIfNeeded();
      await expect(blocks.nth(index)).toHaveAttribute("data-state", /^(drawn|not-drawn)$/, {
        timeout: 30_000,
      });
    }
    await expect(
      page.getByTestId("transcript-turn").filter({ hasText: "Two heavy pages." }).last(),
    ).toBeVisible();
    await expect(page.getByText("Couldn't show this part")).toHaveCount(0);
  });

  test("the cleaning moves a form's children one at a time: a form of 1 MiB of children is ready", async ({
    page,
  }) => {
    await withCleaning(page);
    // Four times the most that is drawn: more children than one call can take.
    const many = fill(1_048_576, "<!doctype html><p>Many</p><form>", "<br>", "</form>");
    const prepared = await prepare(page, many);
    expect(prepared.status).toBe("ready");
    expect(prepared.srcdoc).not.toContain("<form");
  });

  test("a page whose styles spend the cleaning's work is not drawn, and says why", async ({
    page,
  }) => {
    await withCleaning(page);
    const html = `<style>${"p { color: red } ".repeat(20)}</style><p>x</p>`;
    expect((await prepare(page, html, 100)).status).toBe("too-much-work");
    expect((await prepare(page, html)).status).toBe("ready");
  });

  test("a template's content and a declarative shadow root are taken out", async ({
    page,
    browser,
  }) => {
    const html = `<p>Templates</p><template><img src="https://outside.example/template.png"></template><div><template shadowrootmode="open"><img src="https://outside.example/shadow.png"></template></div>`;
    // With no lock, the shadow root's picture loads.
    const control = await frameIn(browser, { srcdoc: html, sandbox: PERMISSIVE, policy: null });
    expect(control.seen.requests).toContain("outside:shadow.png");
    await control.close();
    await withCleaning(page);
    const prepared = await prepare(page, html);
    expect(prepared.status).toBe("ready");
    expect(prepared.srcdoc).not.toContain("template");
    expect(prepared.srcdoc).not.toContain("outside.example");
    const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
    const { seen, close } = await frameIn(browser, {
      srcdoc: prepared.srcdoc!.replace(policy, ""),
      sandbox: PERMISSIVE,
      policy: null,
    });
    expect(seen.requests).toEqual([]);
    await close();
  });

  // Ways an address can be out of the cleaning's sight. The frame's own policy is the lock that
  // stops each by itself; what the cleaning does to it comes on top.
  const HIDDEN = {
    "spelled with escapes in a style": {
      html: `<style>@\\69mport "${OUTSIDE}sheet.css"; p { background: u\\72l("${OUTSIDE}escaped.png") }</style><p style='border-image: \\75rl(${OUTSIDE}inline.png)'>Styles</p>`,
      asks: ["outside:sheet.css", "outside:escaped.png", "outside:inline.png"],
    },
    "in a document of its own": {
      html: `<iframe src='data:text/html,<img src=${OUTSIDE}framed.png>'></iframe><object data='data:text/html,<img src=${OUTSIDE}object.png>'></object>`,
      asks: ["outside:framed.png", "outside:object.png"],
    },
  };
  for (const [how, { html, asks }] of Object.entries(HIDDEN))
    test(`#1417: an address ${how} loads nothing`, async ({ page, browser }) => {
      const control = await frameIn(browser, { srcdoc: html, sandbox: PERMISSIVE, policy: null });
      for (const asked of asks) await expect.poll(() => control.seen.requests).toContain(asked);
      await control.close();
      await withCleaning(page);
      const prepared = await prepare(page, html);
      expect(prepared.status).toBe("ready");
      for (const srcdoc of [withPolicy(html), prepared.srcdoc!]) {
        const { seen, close } = await frameIn(browser, {
          srcdoc,
          sandbox: PERMISSIVE,
          policy: null,
        });
        expect(seen.requests).toEqual([]);
        await close();
      }
    });

  test("#1417: a formula that reads as something else the second time loads nothing", async ({
    page,
    browser,
  }) => {
    const html = `<p>Formula</p><form><math><mtext></form><form><mglyph><style></math><img src=${OUTSIDE}formula.png></style>`;
    await withCleaning(page);
    // Read once its picture is a style's text; written out and read again, it is a picture.
    const [first, second] = await page.evaluate((html) => {
      const read = (text: string) => new DOMParser().parseFromString(text, "text/html");
      const once = read(html);
      const again = once.documentElement.outerHTML;
      return [once.images.length, again] as const;
    }, html);
    expect(first).toBe(0);
    const control = await frameIn(browser, { srcdoc: second, sandbox: PERMISSIVE, policy: null });
    await expect.poll(() => control.seen.requests).toContain("outside:formula.png");
    await control.close();
    const prepared = await prepare(page, html);
    expect(prepared.status).toBe("ready");
    const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
    // Each lock by itself: the cleaning, and the policy on the page as it reads the second time.
    for (const srcdoc of [prepared.srcdoc!.replace(policy, ""), withPolicy(second)]) {
      const { seen, close } = await frameIn(browser, { srcdoc, sandbox: PERMISSIVE, policy: null });
      expect(seen.requests).toEqual([]);
      await close();
    }
  });
});
