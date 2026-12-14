// Drive the production page shell with the engine's compiled bytes. No app
// bridge, host APIs, test builds of React or bot program are involved here.
import { test, expect, type Page } from "@playwright/test";
import { pageRuntime } from "../packages/engine/pages/build.ts";
import { previewInChrome } from "../packages/engine/src/tools/page-preview.ts";
import { compilePage } from "../packages/engine/src/tools/page.ts";

async function mount(page: Page, input: { jsx: string } | { html: string }) {
  const { frame, worker } = await pageRuntime();
  const source = await compilePage(input, { botId: "example", botsRoot: "" });
  await page.goto("data:text/html,<!doctype html><body>");
  await page.evaluate(
    ({ frame, worker, source }) => {
      const child = document.createElement("iframe");
      child.sandbox = "allow-scripts";
      child.style.cssText = "border:0;width:100%;height:720px";
      window.addEventListener("message", (event) => {
        if (event.source !== child.contentWindow || !event.data?.clawtratePage) return;
        if (event.data.listening)
          child.contentWindow!.postMessage(
            { openPage: true, source, runtime: worker, dark: false },
            "*",
          );
        if (event.data.height) child.style.height = event.data.height + "px";
        if (event.data.error) document.body.dataset.error = event.data.error;
        if (event.data.log) document.body.dataset.log = event.data.log;
      });
      child.srcdoc = frame;
      document.body.append(child);
    },
    { frame, worker, source },
  );
  return page.frameLocator("iframe");
}

const prototype = `import React, {useState} from "react";
const bookings = [
  ["09:00", "Studio tour", "Mira Bell", "Booked"],
  ["10:30", "Material review", "Jay Lee", "Pending"],
  ["14:00", "Lighting test", "Mira Bell", "Booked"],
];
export default function Agenda(){
  const [filter,setFilter]=useState<string>("All");
  const [query,setQuery]=useState("");
  const [selected,select]=useState<string|null>(null);
  return <main>
    <style>{\`
      main{color:#24382d;background:#f7f6f2;border:1px solid #d7d9d2;border-radius:16px;padding:clamp(16px,4vw,36px)}
      header,nav,.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
      header{justify-content:space-between}
      h1{font:normal 36px/1.1 Georgia,serif;letter-spacing:-1.4px;margin:0}
      nav{gap:6px;margin:24px 0 16px}
      button,input{border:none;border-radius:8px;padding:10px 14px;background:transparent}
      input{border:1px solid #cdd0ca;min-width:0}
      button[aria-pressed=true]{background:#234f45;color:white}
      .row{border-top:1px solid #dcdfd9;width:100%;text-align:left;border-radius:0;padding:18px 0}
      .row:hover{color:#12705b}
      .row time{font:14px/1 monospace;color:#62685f}
      .row span{margin-left:auto;font-size:14px;color:#505c54}
      aside{border-left:3px solid #9ab0a1;padding:8px 12px}
    \`}</style>
    <header><h1>Studio bookings</h1><input aria-label="Find a guest" placeholder="Find a guest" value={query} onChange={e=>setQuery(e.target.value)}/></header>
    <nav>{["All","Booked","Pending"].map(name=><button key={name} aria-pressed={filter===name} onClick={()=>{setFilter(name);select(null)}}>{name}</button>)}</nav>
    {bookings.filter(([, ,person,status])=>(filter==="All"||filter===status)&&person.includes(query)).map(([time,title,person])=>
      <button className="row" key={time} onClick={()=>select(title)}><time>{time}</time><b>{title}</b><span>{person}</span></button>
    )}
    {selected&&<aside>{selected} details</aside>}
  </main>
}`;
test("F-065 a React product mock responds to text, detail and filter controls", async ({
  page,
}) => {
  const app = await mount(page, { jsx: prototype });
  await expect(app.getByRole("heading")).toHaveText("Studio bookings");
  await expect(app.locator("time")).toHaveCount(3);
  await app.getByRole("textbox").fill("Mira");
  await expect(app.locator("time")).toHaveCount(2);
  await app.getByText("Lighting test").click();
  await expect(app.locator("aside")).toHaveText("Lighting test details");
  await app.getByRole("textbox").clear();
  await app.getByRole("button", { name: "Pending" }).click();
  await expect(app.locator("time")).toHaveText(["10:30"]);
  await expect(app.locator("aside")).toHaveCount(0);
});

test("F-065 the display accepts local canvas and refuses navigation, scripts in the display and network requests", async ({
  page,
}) => {
  const requests: string[] = [];
  await page.route("https://outside.example/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const app = await mount(page, {
    html: `<style>body{background:url(https://outside.example/b)}</style>
    <img src="https://outside.example/i"><a href="https://outside.example/a">Link</a><iframe src="https://outside.example/f"></iframe>
    <canvas width="30" height="20"></canvas><button onclick="window.bad=true">Paint</button><output></output>
    <script>
      const context=document.querySelector("canvas").getContext("2d");
      context.fillStyle="#cc4400";context.fillRect(0,0,30,20);
      fetch("https://outside.example/").catch(()=>{document.querySelector("output").textContent="offline"});
    </script>`,
  });
  await expect(app.locator("output")).toHaveText("offline");
  await expect(app.locator("iframe, [onclick], [href], [src], script")).toHaveCount(0);
  await expect
    .poll(() =>
      app.locator("canvas").evaluate((el) => {
        const copy = document.createElement("canvas").getContext("2d")!;
        copy.drawImage(el as HTMLCanvasElement, 0, 0);
        return [...copy.getImageData(1, 1, 1, 1).data];
      }),
    )
    .toEqual([204, 68, 0, 255]);
  await app.getByText("Link").click();
  expect(requests).toEqual([]);
});

test("F-065 the whole page grows and shrinks with its content and receives keyboard events", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<button>Open agenda</button>
    <section style="height:1220px" hidden>Tomorrow</section>
    <script>
    const section=document.querySelector("section");
    document.querySelector("button").addEventListener("click",()=>section.hidden=false);
    window.addEventListener("keydown",e=>{if(e.key==="ArrowLeft")section.hidden=true});
    </script>`,
  });
  const height = () => page.locator("iframe").evaluate((el) => el.clientHeight);
  await expect(app.getByRole("button")).toBeVisible();
  await expect.poll(height).toBeLessThan(120);
  await app.getByRole("button").click();
  await expect.poll(height).toBeGreaterThan(1220);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(height).toBeLessThan(120);
});

test("F-065 full-height pages survive a suspended tab and keep their controls", async ({
  page,
}) => {
  await page.clock.install();
  const app = await mount(page, {
    html: `<main style="min-height:100vh"><button>Continue</button></main>
      <script>
        const button = document.querySelector("button");
        button.addEventListener("click", () => { button.textContent = String(innerHeight); });
      </script>`,
  });
  const button = app.getByRole("button");
  await expect(button).toBeVisible();
  await page.clock.fastForward("02:00");
  await button.click();
  await expect(button).toHaveText("720");
  await expect(page.locator("body")).not.toHaveAttribute("data-error");
});

test("F-065 a broken script reports a failure and the surrounding page still works", async ({
  page,
}) => {
  await mount(page, { html: `<script>throw new Error("Cannot load deck")</script>` });
  await expect(page.locator("body")).toHaveAttribute(
    "data-error",
    /Cannot load deck|page stopped/i,
  );
});

process.stderr.write(
  "[preview-debug] " +
    (await import("node:child_process"))
      .execSync("df -h /dev/shm 2>&1; nproc 2>&1; free -m 2>&1; true")
      .toString(),
);
for (let i = 0; i < 20; i++)
  test(`F-065 a private preview pictures a canvas at its real scale and a tall page to its end ${i}`, async ({
    page,
  }) => {
    if (process.env.CI)
      (await import("node:child_process")).execSync(
        "sudo sh -c 'sync; echo 3 > /proc/sys/vm/drop_caches'",
      );
    const { frame, worker, preview } = await pageRuntime();
    // A canvas twice its drawn size and redrawn every frame, then enough page to pass the
    // preview's own viewport, ending in a green bar.
    const source = await compilePage(
      {
        html: `<style>body{margin:0;background:#fff}canvas{display:block;width:100%;height:auto}</style>
      <canvas width="1440" height="720"></canvas>
      <div style="height:1100px"></div><div style="height:40px;background:#0a0"></div>
      <script>
        const context = document.querySelector("canvas").getContext("2d");
        (function draw() {
          context.fillStyle = "#c00"; context.fillRect(0, 0, 720, 720);
          context.fillStyle = "#06c"; context.fillRect(720, 0, 720, 720);
          requestAnimationFrame(draw);
        })();
      </script>`,
      },
      { botId: "example", botsRoot: "" },
    );
    const capture = (offset: number) =>
      previewInChrome(
        preview,
        { frame, worker, page: source, width: 728, offset, dark: true, check: "" },
        new AbortController().signal,
      ).catch((error: Error) => {
        if (/Preview needs Chrome/.test(error.message)) return null;
        throw error;
      });
    // Read the PNG back in this test's own browser. A negative y counts from the bottom.
    const read = (png: string, points: [number, number][]) =>
      page.evaluate(
        async ({ png, points }) => {
          const image = await createImageBitmap(
            await (await fetch("data:image/png;base64," + png)).blob(),
          );
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
          context.drawImage(image, 0, 0);
          return {
            height: image.height,
            colors: points.map(([x, y]) =>
              Array.from(
                context.getImageData(x, y < 0 ? image.height + y : y, 1, 1).data.slice(0, 3),
              ),
            ),
          };
        },
        { png, points },
      );
    const whole = await capture(0);
    test.skip(!whole, "This machine has no Chrome, Chromium or Edge for the preview.");
    if (!whole || typeof whole === "string" || !whole.png) throw new Error("No picture.");
    const [red, blue, green, white] = [
      [204, 0, 0],
      [0, 102, 204],
      [0, 170, 0],
      [255, 255, 255],
    ];
    expect(
      await read(whole.png, [
        [100, 100],
        [620, 100],
        [364, -10],
      ]),
    ).toEqual({ height: 1504, colors: [red, blue, green] });
    const end = await capture(1200);
    if (!end || typeof end === "string" || !end.png) throw new Error("No picture.");
    // The right edge is the page itself, with no scrollbar drawn over it.
    expect(
      await read(end.png, [
        [724, 100],
        [364, -10],
      ]),
    ).toEqual({ height: 304, colors: [white, green] });
  });

test("F-065 a page's ordinary code works: selects, built events, storage, boxes, and one failing handler", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<select id="day"><option value="1">1st</option><option value="15">15th</option></select>
    <div class="zone" style="width:200px;height:40px">Drop here</div>
    <button id="break">Break</button><button id="count">Count</button><output></output>
    <script>
      const out = document.querySelector("output"), day = document.getElementById("day");
      day.value = "15";
      localStorage.setItem("presses", "0");
      day.addEventListener("change", () => { out.textContent = day.value + " at " + day.selectedIndex; });
      document.getElementById("break").addEventListener("click", () => { throw new Error("one handler"); });
      document.getElementById("count").addEventListener("click", (event) => {
        localStorage.setItem("presses", String(Number(localStorage.getItem("presses")) + 1));
        const zone = document.querySelector(".zone").getBoundingClientRect();
        out.textContent = [
          localStorage.getItem("presses"),
          event instanceof MouseEvent,
          new KeyboardEvent("keydown", { key: "a" }).key,
          zone.width,
          document.elementFromPoint(zone.left + 5, zone.top + 5).className,
        ].join(" ");
      });
    </script>`,
  });
  await expect(app.locator("select")).toHaveValue("15");
  await app.locator("select").selectOption("1");
  await expect(app.locator("output")).toHaveText("1 at 0");
  // Once the page has started, one handler's error leaves the rest working, as in a browser.
  await page.waitForTimeout(400);
  await app.getByRole("button", { name: "Break" }).click();
  await app.getByRole("button", { name: "Count" }).click();
  await expect(app.locator("output")).toHaveText("1 true a 200 zone");
  await expect(page.locator("body")).not.toHaveAttribute("data-error");

  const react = await mount(page, {
    jsx: `export default function App(){
      const [size, setSize] = React.useState("m");
      return <main><select aria-label="Size" value={size} onChange={(e) => setSize(e.target.value)}>
        <option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option>
      </select><button onClick={() => setSize("s")}>Small</button><output>{size}</output></main>
    }`,
  });
  await expect(react.locator("select")).toHaveValue("m");
  await react.locator("select").selectOption("l");
  await expect(react.locator("output")).toHaveText("l");
  await expect(react.locator("select")).toHaveValue("l");
  // React sets only the option it wants and leaves the old one to the select.
  await react.getByRole("button", { name: "Small" }).click();
  await expect(react.locator("output")).toHaveText("s");
  await expect(react.locator("select")).toHaveValue("s");

  const plain = await mount(page, {
    html: `<select><option>a</option><option selected>b</option><option>
        Large size
      </option></select><output></output>
    <script>
      const select = document.querySelector("select");
      select.options[2].selected = true;
      document.querySelector("output").textContent = select.value + " at " + select.selectedIndex;
    </script>`,
  });
  await expect(plain.locator("output")).toHaveText("Large size at 2");
  await expect(plain.locator("select")).toHaveValue("Large size");
});

test("F-065 a page that fails while it starts says so, in React and in an async start", async ({
  page,
}) => {
  await mount(page, {
    jsx: `export default function App(){ throw new Error("first view broke"); }`,
  });
  await expect(page.locator("body")).toHaveAttribute("data-error", /first view broke/);
  await mount(page, {
    html: `<p>Deck</p><script>(async () => { await null; throw new Error("start broke"); })();</script>`,
  });
  await expect(page.locator("body")).toHaveAttribute("data-error", /start broke/);
});

test("F-065 a page that loses its view after it has started says so too", async ({ page }) => {
  // React takes the whole view down when a later render throws.
  const react = await mount(page, {
    jsx: `export default function App(){
      const [cards, setCards] = React.useState(["one"]);
      return <button onClick={() => setCards(null)}>{cards.length} card</button>
    }`,
  });
  await expect(react.getByRole("button")).toHaveText("1 card");
  await page.waitForTimeout(400);
  await react.getByRole("button").click();
  await expect(page.locator("body")).toHaveAttribute("data-error", /null|length/);

  // More than the display draws.
  const grown = await mount(page, {
    html: `<button>Grow</button><ul></ul><script>
      document.querySelector("button").addEventListener("click", () => {
        document.querySelector("ul").innerHTML = "<li>row</li>".repeat(6000);
      });
    </script>`,
  });
  await expect(grown.getByRole("button")).toBeVisible();
  await page.waitForTimeout(400);
  await grown.getByRole("button").click();
  await expect(page.locator("body")).toHaveAttribute("data-error", /too complex/);
});

test("F-065 a captured pointer keeps its element until it lifts, and an inline handler is reported", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<div id="knob" style="width:60px;height:60px;background:#888"></div>
    <div id="far" style="width:300px;height:60px">Elsewhere</div><output>moves 0</output>
    <button onclick="document.querySelector('output').textContent='inline'">Inline</button>
    <button id="mark">Mark</button>
    <script>
      const knob = document.getElementById("knob"), out = document.querySelector("output");
      let moves = 0;
      knob.addEventListener("pointerdown", (event) => knob.setPointerCapture(event.pointerId));
      knob.addEventListener("pointermove", () => { out.textContent = "moves " + ++moves; });
      document.getElementById("mark").addEventListener("click", () => { out.textContent = "marked at " + moves; });
    </script>`,
  });
  const knob = (await app.locator("#knob").boundingBox())!;
  const far = (await app.locator("#far").boundingBox())!;
  await page.mouse.move(knob.x + 20, knob.y + 20);
  await page.mouse.down();
  // Three moves that all end outside the knob still reach it.
  await page.mouse.move(far.x + 200, far.y + 30, { steps: 3 });
  await expect(app.locator("output")).toHaveText("moves 4");
  await page.mouse.up();
  await page.mouse.move(far.x + 100, far.y + 30, { steps: 3 });
  await app.getByRole("button", { name: "Inline" }).click();
  // Events arrive in order, so this press comes after every move above.
  await app.getByRole("button", { name: "Mark" }).click();
  await expect(app.locator("output")).toHaveText("marked at 4");
  await expect(page.locator("body")).toHaveAttribute("data-log", /inline handler/);
});
