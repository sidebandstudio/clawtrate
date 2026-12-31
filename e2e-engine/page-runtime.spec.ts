// Drive the production page shell with the engine's compiled bytes. No app
// bridge, host APIs, test builds of React or bot program are involved here.
import { test, expect, type Page } from "@playwright/test";
import { MAX_APP_OPS } from "../packages/core/src/apps.ts";
import { pageRuntime } from "../packages/engine/pages/build.ts";
import { compilePage } from "../packages/engine/src/tools/page.ts";

async function mount(
  page: Page,
  input: { jsx: string } | { html: string },
  kept: [string, string][] = [],
  more: object = {},
) {
  const { frame, worker } = await pageRuntime();
  const source = await compilePage(input, { botId: "example", botsRoot: "" });
  await page.goto("data:text/html,<!doctype html><body>");
  await page.evaluate(
    ({ frame, worker, source, kept, more }) => {
      const child = document.createElement("iframe");
      child.sandbox = "allow-scripts";
      child.style.cssText = "border:0;width:100%;height:720px";
      window.addEventListener("message", (event) => {
        if (event.source !== child.contentWindow || !event.data?.clawtratePage) return;
        if (event.data.listening)
          child.contentWindow!.postMessage(
            { openPage: true, source, runtime: worker, dark: false, kept, ...more },
            "*",
          );
        if (event.data.height) child.style.height = event.data.height + "px";
        if (typeof event.data.controls === "boolean")
          document.body.dataset.controls = String(event.data.controls);
        if (event.data.error) document.body.dataset.error = event.data.error;
        if (event.data.log) document.body.dataset.log = event.data.log;
        if (typeof event.data.editing === "boolean")
          document.body.dataset.editing = String(event.data.editing);
        if (typeof event.data.edited === "boolean")
          document.body.dataset.edited = String(event.data.edited);
        if (event.data.appWrite) {
          const said = document.body.dataset.said ?? "[]";
          document.body.dataset.said = JSON.stringify([...JSON.parse(said), event.data]);
        }
        if (event.data.kept) document.body.dataset.kept = JSON.stringify(event.data.kept);
      });
      child.srcdoc = frame;
      document.body.append(child);
    },
    { frame, worker, source, kept, more },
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
      document.querySelector("output").dataset.parent = typeof parent;
      const context=document.querySelector("canvas").getContext("2d");
      context.fillStyle="#cc4400";context.fillRect(0,0,30,20);
      fetch("https://outside.example/").catch(()=>{document.querySelector("output").textContent="offline"});
    </script>`,
  });
  await expect(app.locator("output")).toHaveText("offline");
  await expect(app.locator("output")).toHaveAttribute("data-parent", "undefined");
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

test("#3865 a page's localStorage starts with what the host gave back, and each change goes back to it", async ({
  page,
}) => {
  const app = await mount(
    page,
    {
      html: `<input type="checkbox" id="deposit"><output></output><button id="fill">Fill</button>
      <script>
        const box = document.getElementById("deposit"), out = document.querySelector("output");
        box.checked = localStorage.getItem("deposit") === "on";
        out.textContent = [localStorage.length, sessionStorage.length].join(" ");
        box.addEventListener("change", () => localStorage.setItem("deposit", box.checked ? "on" : "off"));
        document.getElementById("fill").addEventListener("click", () => {
          try { localStorage.setItem("big", "x".repeat(40000)); out.textContent = "kept"; }
          catch (error) { out.textContent = error.name + " " + localStorage.getItem("big"); }
        });
      </script>`,
    },
    [
      ["deposit", "on"],
      ["seen", "yes"],
    ],
  );
  await expect(app.locator("#deposit")).toBeChecked();
  await expect(app.locator("output")).toHaveText("2 0");
  await expect(page.locator("body")).not.toHaveAttribute("data-kept");
  await app.locator("#deposit").uncheck();
  await expect(page.locator("body")).toHaveAttribute(
    "data-kept",
    JSON.stringify([
      ["deposit", "off"],
      ["seen", "yes"],
    ]),
  );
  // Past the limit nothing is kept, and the page is told as a browser tells it.
  await app.getByRole("button", { name: "Fill" }).click();
  await expect(app.locator("output")).toHaveText("QuotaExceededError null");

  // What isn't pairs of text is nothing.
  const wrong = await mount(
    page,
    {
      html: `<output></output><script>document.querySelector("output").textContent = localStorage.length</script>`,
    },
    [["deposit", 1]] as unknown as [string, string][],
  );
  await expect(wrong.locator("output")).toHaveText("0");
});

test("#3925 what a page writes goes back once its handler has finished: both of its writes together, and those made before an error", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<button id="both">Save both</button><button id="break">Save and break</button><output></output><script>
      const out = document.querySelector("output");
      document.getElementById("both").addEventListener("click", () => {
        localStorage.setItem("deposit", "on");
        localStorage.setItem("total", "140");
        out.textContent = "saved";
      });
      document.getElementById("break").addEventListener("click", () => {
        localStorage.setItem("deposit", "off");
        out.textContent = "broke";
        throw new Error("one handler");
      });
    </script>`,
  });
  // Every set the page sends from here on, in order.
  await page.evaluate(() =>
    window.addEventListener("message", ({ data }) => {
      if (data?.kept)
        document.body.dataset.sets = (document.body.dataset.sets ?? "") + JSON.stringify(data.kept);
    }),
  );
  const both = JSON.stringify([
    ["deposit", "on"],
    ["total", "140"],
  ]);
  await app.getByRole("button", { name: "Save both" }).click();
  await expect(app.locator("output")).toHaveText("saved");
  await expect(page.locator("body")).toHaveAttribute("data-sets", both);
  await app.getByRole("button", { name: "Save and break" }).click();
  await expect(app.locator("output")).toHaveText("broke");
  await expect(page.locator("body")).toHaveAttribute(
    "data-sets",
    both + both.replace('"on"', '"off"'),
  );
  await expect(page.locator("body")).not.toHaveAttribute("data-error");

  // An error that stops the page as it starts: what it wrote goes back before that.
  await mount(page, {
    html: `<script>localStorage.setItem("deposit", "off");throw new Error("Cannot start")</script>`,
  });
  await expect(page.locator("body")).toHaveAttribute("data-error", /Cannot start/);
  await expect(page.locator("body")).toHaveAttribute("data-kept", '[["deposit","off"]]');
});

test("#3918 a page's sessionStorage takes a large write at start, as it always has", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<output></output><script>
      sessionStorage.setItem("draft", "x".repeat(40000));
      document.querySelector("output").textContent = sessionStorage.getItem("draft").length;
    </script>`,
  });
  await expect(app.locator("output")).toHaveText("40000");
  await expect(page.locator("body")).not.toHaveAttribute("data-error");
});

test("#3918 a page's localStorage counts what it keeps in bytes", async ({ page }) => {
  const app = await mount(page, {
    html: `<button>Fill</button><output></output><script>
      document.querySelector("button").addEventListener("click", () => {
        const out = document.querySelector("output");
        try { localStorage.setItem("words", "文".repeat(18000)); out.textContent = "kept"; }
        catch (error) { out.textContent = error.name + " " + localStorage.length; }
      });
    </script>`,
  });
  await app.getByRole("button", { name: "Fill" }).click();
  await expect(app.locator("output")).toHaveText("QuotaExceededError 0");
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

test("F-065 a captured pointer keeps its element until it lifts", async ({ page }) => {
  const app = await mount(page, {
    html: `<div id="knob" style="width:60px;height:60px;background:#888"></div>
    <div id="far" style="width:300px;height:60px">Elsewhere</div><output>moves 0</output>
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
  // Events arrive in order, so this press comes after every move above.
  await app.getByRole("button", { name: "Mark" }).click();
  await expect(app.locator("output")).toHaveText("marked at 4");
});

test("F-065 each finger keeps its own capture, and losing one says so", async ({ page }) => {
  const app = await mount(page, {
    html: `<div id="a" style="height:40px">A</div><div id="b" style="height:40px">B</div>
    <div id="far" style="height:40px">Far</div><p></p>
    <script>
      const log = [], p = document.querySelector("p");
      const note = (line) => { log.push(line); p.textContent = log.join(", "); };
      for (const id of ["a", "b"]) {
        const el = document.getElementById(id);
        el.addEventListener("pointerdown", (e) => el.setPointerCapture(e.pointerId));
        el.addEventListener("gotpointercapture", (e) => note(id + " got " + e.pointerId));
        el.addEventListener("lostpointercapture", (e) => note(id + " lost " + e.pointerId));
        el.addEventListener("pointermove", (e) => note(id + " move " + e.pointerId + " " + el.hasPointerCapture(e.pointerId)));
      }
    </script>`,
  });
  const touch = (id: string, type: string, pointerId: number) =>
    app.locator(id).dispatchEvent(type, { pointerId, pointerType: "touch", bubbles: true });
  await expect(app.locator("#a")).toBeVisible();
  await touch("#a", "pointerdown", 2);
  await touch("#b", "pointerdown", 3);
  await expect(app.locator("p")).toHaveText("a got 2, b got 3");
  // The first finger lifts over another element. The second still belongs to b.
  await touch("#far", "pointerup", 2);
  await touch("#far", "pointermove", 3);
  await touch("#far", "pointermove", 2);
  await expect(app.locator("p")).toHaveText("a got 2, b got 3, a lost 2, b move 3 true");
});

test("F-065 inline handlers in the page's HTML run, with the names a browser gives them", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<!doctype html><html><body onload="note('loaded')">
    <button onclick="add(1)">Add</button>
    <button onclick="remove(this.textContent)">Undo</button>
    <button id="stop" onclick="return false">Stop</button>
    <input aria-label="Name" oninput="note('typed ' + value)">
    <output></output>
    <script>
      let count = 0;
      const out = document.querySelector("output");
      function note(text) { out.textContent = text; }
      function add(n) { count += n; note("count " + count); }
      function remove(label) { note("removed by " + label); }
      document.addEventListener("click", (e) => { if (e.target.id === "stop") note("stopped " + e.defaultPrevented); });
      // A copy of a handler from the source works too. One in markup a script writes cannot.
      const again = document.querySelector("button").cloneNode(true);
      again.textContent = "Add again";
      document.body.append(again);
      document.body.insertAdjacentHTML("beforeend", "<button onclick=\\"note('late')\\">Late</button>");
    </script></body></html>`,
  });
  await expect(app.locator("output")).toHaveText("loaded");
  await app.getByRole("button", { name: "Add", exact: true }).click();
  await expect(app.locator("output")).toHaveText("count 1");
  await app.getByRole("button", { name: "Add again" }).click();
  await expect(app.locator("output")).toHaveText("count 2");
  // The page's own remove(), not the element's.
  await app.getByRole("button", { name: "Undo" }).click();
  await expect(app.locator("output")).toHaveText("removed by Undo");
  await expect(app.getByRole("button", { name: "Undo" })).toBeVisible();
  await app.getByRole("button", { name: "Stop" }).click();
  await expect(app.locator("output")).toHaveText("stopped true");
  await app.getByRole("textbox").fill("Ada");
  await expect(app.locator("output")).toHaveText("typed Ada");
  await app.getByRole("button", { name: "Late" }).click();
  await expect(app.locator("output")).toHaveText("typed Ada");
  await expect(page.locator("body")).toHaveAttribute("data-log", /inline handler/);
  await expect(page.locator("body")).not.toHaveAttribute("data-error");
});

// A 2 by 2 picture, every pixel 204, 68, 0.
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGM448IARAwQCgAg/gRB6hetNwAAAABJRU5ErkJggg==";
test("F-065 a page starts observers, animations and images and moves focus on a click", async ({
  page,
}) => {
  const app = await mount(page, {
    html: `<button id="go">Go</button><button id="next">Next</button>
    <div id="box" style="width:240px;padding:10px">Box</div>
    <canvas width="4" height="4"></canvas>
    <p id="seen"></p><p id="size"></p><p id="moved"></p><p id="image"></p><p id="focus"></p>
    <div id="far" style="margin-top:2400px;height:40px">Far</div>
    <script>
      const text = (id, value) => { document.getElementById(id).textContent = value; };
      const seen = [];
      new IntersectionObserver((entries) => {
        for (const e of entries) seen.push(e.target.id + " " + e.isIntersecting);
        text("seen", seen.join(", "));
      }, { threshold: [0] }).observe(document.getElementById("far"));
      const box = document.getElementById("box");
      new ResizeObserver(([entry]) => {
        text("size", entry.contentRect.width + " in " + entry.borderBoxSize[0].inlineSize);
      }).observe(box);
      const motion = box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
      motion.finished.then((done) => text("moved", done.playState));
      const context = document.querySelector("canvas").getContext("2d");
      const image = new Image();
      image.onload = () => {
        context.drawImage(image, 0, 0, 4, 4);
        text("image", image.complete + " " + image.naturalWidth);
      };
      image.src = "${png}";
      document.getElementById("go").addEventListener("click", () => {
        box.style.width = "300px";
        document.getElementById("next").focus();
        text("focus", document.activeElement.id);
      });
    </script>`,
  });
  await expect(app.locator("#seen")).toHaveText("far false");
  // The frame sizes boxes by their border, so 240 wide holds 220 of content.
  await expect(app.locator("#size")).toHaveText("220 in 240");
  await expect(app.locator("#moved")).toHaveText("finished");
  await expect(app.locator("#image")).toHaveText("true 2");
  await expect
    .poll(() =>
      app.locator("canvas").evaluate((el) => {
        const copy = document.createElement("canvas").getContext("2d")!;
        copy.drawImage(el as HTMLCanvasElement, 0, 0);
        return [...copy.getImageData(1, 1, 1, 1).data];
      }),
    )
    .toEqual([204, 68, 0, 255]);
  // Scrolling the conversation brings the far element into view.
  await page.evaluate(() => scrollTo(0, 2000));
  await expect(app.locator("#seen")).toHaveText("far false, far true");
  await app.getByRole("button", { name: "Go" }).click();
  await expect(app.locator("#size")).toHaveText("280 in 300");
  // The sandbox can deny focus before user interaction. Target a different
  // button so the click alone cannot satisfy either focus assertion.
  await expect(app.locator("#focus")).toHaveText("next");
  await expect(app.locator("#next")).toBeFocused();
  await expect(page.locator("body")).not.toHaveAttribute("data-error");
});

test("F-065 with reduced motion a page's animation ends at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const app = await mount(page, {
    html: `<div>Card</div><p></p><script>
      const started = performance.now();
      document.querySelector("div").animate({ transform: ["scale(0.9)", "none"] }, 10000)
        .finished.then(() => { document.querySelector("p").textContent = performance.now() - started < 2000 ? "ended" : "slow"; });
    </script>`,
  });
  await expect(app.locator("p")).toHaveText("ended");
});

test("F-065 mouseenter, mouseleave, wheel and scroll reach the page", async ({ page }) => {
  const app = await mount(page, {
    html: `<div id="zone" style="width:200px;height:60px;background:#888">Zone</div>
    <div id="list" style="height:80px;overflow:auto"><div style="height:400px">Long</div></div>
    <button>Back to top</button><p id="log"></p>
    <script>
      const log = [], zone = document.getElementById("zone"), list = document.getElementById("list");
      const note = (line) => { log.push(line); document.getElementById("log").textContent = log.join(", "); };
      zone.addEventListener("mouseenter", () => note("enter"));
      zone.addEventListener("mouseleave", () => note("leave"));
      document.addEventListener("mouseenter", () => note("document"));
      zone.addEventListener("wheel", (e) => note("wheel " + Math.sign(e.deltaY) + " " + (e instanceof WheelEvent)));
      list.addEventListener("scroll", () => note("scroll " + list.scrollTop));
      document.querySelector("button").addEventListener("click", () => { list.scrollTop = 0; });
    </script>`,
  });
  const zone = (await app.locator("#zone").boundingBox())!;
  await page.mouse.move(zone.x + 20, zone.y + 20);
  await expect(app.locator("#log")).toHaveText("enter");
  await page.mouse.wheel(0, 40);
  await expect(app.locator("#log")).toHaveText("enter, wheel 1 true");
  await page.mouse.move(zone.x + 20, zone.y + 200);
  await expect(app.locator("#log")).toHaveText(/^enter, wheel 1 true, leave/);
  await app.locator("#list").evaluate((el) => (el.scrollTop = 100));
  await expect(app.locator("#log")).toHaveText(/scroll 100$/);
  await app.getByRole("button").click();
  await expect.poll(() => app.locator("#list").evaluate((el) => el.scrollTop)).toBe(0);
  await expect(app.locator("#log")).toHaveText(/scroll 0$/);
  await expect(app.locator("#log")).not.toHaveText(/document/);
});

test("F-065 a multiple select gives the page every chosen value", async ({ page }) => {
  const app = await mount(page, {
    html: `<select multiple aria-label="Colours"><option>Red</option><option>Green</option><option>Blue</option></select>
    <output></output><script>
      const select = document.querySelector("select"), out = document.querySelector("output");
      select.addEventListener("change", () => {
        out.textContent = Array.from(select.selectedOptions, (o) => o.value).join(" and ") + " at " + select.selectedIndex;
      });
    </script>`,
  });
  await app.locator("select").selectOption(["Red", "Blue"]);
  await expect(app.locator("output")).toHaveText("Red and Blue at 0");
  // The page redraws, and the person's choice stays.
  await expect(app.locator("select")).toHaveValues(["Red", "Blue"]);

  const react = await mount(page, {
    jsx: `export default function App(){
      const [chosen, choose] = React.useState(["s"]);
      return <main><select multiple aria-label="Sizes" value={chosen}
        onChange={(e) => choose(Array.from(e.target.selectedOptions, (o) => o.value))}>
        <option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option>
      </select><output>{chosen.join(" ")}</output></main>
    }`,
  });
  await expect(react.locator("select")).toHaveValues(["s"]);
  await react.locator("select").selectOption(["m", "l"]);
  await expect(react.locator("output")).toHaveText("m l");
  await expect(react.locator("select")).toHaveValues(["m", "l"]);
});

test("F-065 a select's choice follows a browser's rules", async ({ page }) => {
  const app = await mount(page, {
    html: `<select id="two"><option selected>First</option><option selected>Last</option></select>
    <select id="none"><option>Only</option></select><output></output>
    <script>
      const two = document.getElementById("two"), none = document.getElementById("none");
      const before = none.value + " at " + none.selectedIndex;
      none.value = "missing";
      document.querySelector("output").textContent =
        two.value + " at " + two.selectedIndex + "; " + before + "; [" + none.value + "] at " + none.selectedIndex;
    </script>`,
  });
  await expect(app.locator("output")).toHaveText("Last at 1; Only at 0; [] at -1");
  await expect(app.locator("#two")).toHaveValue("Last");
});

test("F-065 elementFromPoint finds the element on top that takes the pointer", async ({ page }) => {
  const app = await mount(page, {
    html: `<div style="position:relative;height:100px">
      <div id="top" style="position:absolute;inset:0;z-index:2">Top</div>
      <div id="under" style="position:absolute;inset:0;z-index:1">Under</div>
      <div id="glass" style="position:absolute;inset:0;z-index:5;pointer-events:none">Glass</div>
    </div><button>Probe</button><output></output>
    <script>
      document.querySelector("button").addEventListener("click", () => {
        const at = document.getElementById("top").getBoundingClientRect();
        document.querySelector("output").textContent = document.elementFromPoint(at.left + 5, at.top + 5).id;
      });
    </script>`,
  });
  await app.getByRole("button").click();
  await expect(app.locator("output")).toHaveText("top");

  // Moved by a CSS transition alone, with no draw after it.
  const moved = await mount(page, {
    html: `<style>.moved{transform:translateX(300px)}</style>
    <div id="track" style="height:40px"><div id="slide" style="width:100px;height:40px;transition:transform .3s">Slide</div></div>
    <button id="move">Move</button><button id="probe">Probe</button><output></output>
    <script>
      document.getElementById("move").addEventListener("click", () => document.getElementById("slide").classList.add("moved"));
      document.getElementById("probe").addEventListener("click", () => {
        const at = document.getElementById("track").getBoundingClientRect();
        document.querySelector("output").textContent = document.elementFromPoint(at.left + 350, at.top + 10).id;
      });
    </script>`,
  });
  await moved.getByRole("button", { name: "Move" }).click();
  await page.waitForTimeout(800);
  await moved.getByRole("button", { name: "Probe" }).click();
  await expect(moved.locator("output")).toHaveText("slide");
});

test("F-065 a failure with no words, or after a held-back start, still says the page stopped", async ({
  page,
}) => {
  const react = await mount(page, {
    jsx: `export default function App(){
      const [broken, breakIt] = React.useState(false);
      if (broken) throw "";
      return <button onClick={() => breakIt(true)}>Break</button>
    }`,
  });
  await page.waitForTimeout(400);
  await react.getByRole("button").click();
  await expect(page.locator("body")).toHaveAttribute("data-error", /^The page stopped\./);

  await mount(page, { html: `<p>Deck</p><script>Promise.reject("");</script>` });
  await expect(page.locator("body")).toHaveAttribute("data-error", "The page stopped.");

  const late = await mount(page, {
    html: `<p>Loading</p><script>
      setTimeout(() => { document.querySelector("p").textContent = "Half"; throw new Error("late start broke"); }, 600);
    </script>`,
  });
  await expect(late.locator("p")).toHaveText("Loading");
  await expect(page.locator("body")).toHaveAttribute("data-error", /late start broke/);
});

test("F-065 React's error keeps the components it passed through", async ({ page }) => {
  await mount(page, {
    jsx: `function Card(){ throw new Error("card broke"); }
    export default function App(){ return <main><Card /></main>; }`,
  });
  await expect(page.locator("body")).toHaveAttribute(
    "data-error",
    /^card broke\n\s+in Card\n\s+in App/,
  );
});

test("F-065 a saved React page opened in a browser without reportError reports its own error", async ({
  page,
}) => {
  const source = await compilePage(
    { jsx: `export default function App(){ throw new Error("saved page broke"); }` },
    { botId: "example", botsRoot: "" },
  );
  await page.route("http://saved.example/", (route) =>
    route.fulfill({ contentType: "text/html", body: source }),
  );
  await page.addInitScript(() => {
    delete (window as { reportError?: unknown }).reportError;
  });
  const reported = page.waitForEvent("pageerror");
  await page.goto("http://saved.example/");
  expect((await reported).message).toMatch(/saved page broke/);
});

/** What the host tells an app's page. */
const tellApp = (page: Page, message: object) =>
  page.evaluate(
    (message) =>
      document
        .querySelector("iframe")!
        .contentWindow!.postMessage({ openPage: true, ...message }, "*"),
    message,
  );
/** What the page asked of its records, whole as the frame let it through. */
const said = async (page: Page) =>
  JSON.parse((await page.locator("body").getAttribute("data-said")) ?? "[]");
const by = { kind: "person", name: "You", you: true };
const set = (id: string, reps: number, at: number) => ({
  ...{ id, collection: "sets", values: { reps }, createdAt: at, updatedAt: at, by },
});

const tracker = `import { useState } from "react";
import { useRecords, useApp, useDraft } from "clawtrate/app";
export default function App() {
  const sets = useRecords("sets");
  const { loading, connected } = useApp();
  const [reps, setReps] = useDraft("reps", "");
  const [error, setError] = useState("");
  return <main>
    <style>{"main{background:#102030;color:#fff}"}</style>
    <p id="state">{loading ? "loading" : connected ? "connected" : "away"}</p>
    <ol>{sets.items.map((each) => <li key={each.id}>{each.reps + " by " + each.by.name}
      <button aria-label={"Remove " + each.reps} onClick={() => sets.remove(each.id)}/></li>)}</ol>
    <input aria-label="Reps" value={reps} onChange={(event) => setReps(event.target.value)}/>
    <button onClick={() => sets.add({ reps: Number(reps) }).then((added) => { setReps(""); setError("in " + added.reps) }, (reason) => setError(reason.message))}>Log</button>
    <output>{error}</output>
  </main>;
}`;

for (const [change, before, after] of [
  ["the same id", '<input id="note">', '<input><input id="note">'],
  ["the same place", "<input>", "<input>"],
  ["an unnamed input removed", "<input><input>", "<input>"],
  ["swapped ids", '<input id="a"><input id="b">', '<input id="b"><input id="a">'],
] as const) {
  test(`#7032: redrawing the form with ${change} keeps the edit and its first value`, async ({
    page,
  }) => {
    const html = `<form>${before}</form><button>Redraw</button>
      <script>
        const field = document.querySelector("form").lastElementChild;
        field.value = "First";
        document.querySelector("button").onclick = () => {
          const form = document.createElement("form");
          form.innerHTML = '${after}';
          form.lastElementChild.value = field.value;
          form.lastElementChild.setAttribute("aria-label", "Redrawn");
          document.querySelector("form").replaceWith(form);
        };
      </script>`;
    const app = await mount(page, { html }, [], { app: { connected: true } });
    const host = page.locator("body");
    await app.getByRole("textbox").last().fill("Still typing");
    await app.getByRole("button").click();
    const next = app.getByLabel("Redrawn");
    await expect(next).toHaveValue("Still typing");
    await expect(host).toHaveAttribute("data-editing", "false");
    await expect(host).toHaveAttribute("data-edited", "true");
    await next.fill("First");
    await expect(host).toHaveAttribute("data-edited", "false");
  });
}

test("#7032: a checkbox with the same id as a removed text field does not inherit its edit", async ({
  page,
}) => {
  const html = `<form><input id="note"></form><button>Redraw</button>
    <script>document.querySelector("button").onclick = () => {
      document.querySelector("form").innerHTML = '<input type="checkbox" id="note" value="Draft">';
    }</script>`;
  const app = await mount(page, { html }, [], { app: { connected: true } });
  const host = page.locator("body");
  await app.getByRole("textbox").fill("Draft");
  await expect(host).toHaveAttribute("data-edited", "true");
  await app.getByRole("button").click();
  await expect(app.getByRole("checkbox")).not.toBeChecked();
  await expect(host).toHaveAttribute("data-edited", "false");
});

for (const control of ["checkbox", "radio", "switch"]) {
  test(`#7032: a ${control} that saves itself on click is clean`, async ({ page }) => {
    const toggle =
      control === "switch"
        ? '<button role="switch" aria-checked="false"><span>Pack</span></button>'
        : `<input type="${control}">`;
    const html = `${toggle}<script>
      const field = document.querySelector("input,button");
      field.onclick = () => {
        if (field.localName === "button") field.setAttribute("aria-checked","true");
        localStorage.setItem("packed", String(field.checked || field.getAttribute("aria-checked")));
      };
    </script>`;
    const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
    const host = page.locator("body");
    await (control === "switch" ? app.locator("span") : app.locator("input")).click();
    await expect(host).toHaveAttribute("data-kept", '[["packed","true"]]');
    await expect(host).toHaveAttribute("data-editing", "false");
    await expect(host).toHaveAttribute("data-edited", "false");
  });
}

for (const control of ["textarea", "select"]) {
  test(`#7032: saving the same text in another field leaves the ${control} unsaved`, async ({
    page,
  }) => {
    const html = `<input><textarea></textarea><select><option>A</option><option>B</option></select>
      <script>
        const note = document.querySelector("input");
        note.oninput = () => {
          localStorage.setItem("note", note.value);
          note.value = "";
        };
      </script>`;
    const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
    const field = app.locator(control);
    if (control === "select") {
      await field.press("b");
      await expect(field).toHaveValue("B");
    } else await field.fill("a");
    await app.locator("input").fill(control === "select" ? "B" : "a");
    const host = page.locator("body");
    await expect(host).toHaveAttribute("data-kept", /note/);
    await expect(app.locator("input")).toHaveValue("");
    await expect(host).toHaveAttribute("data-edited", "true");
    if (control === "select") {
      await field.press("a");
      await expect(host).toHaveAttribute("data-edited", "false");
    }
  });
}

test("#7032: choosing the original radio option clears the edit", async ({ page }) => {
  const html = `<input type="radio" name="choice" checked><input type="radio" name="choice">
    <output></output><script>document.querySelectorAll("input")[1].onchange = () =>
      document.querySelector("output").textContent = "Changed"</script>`;
  const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
  const host = page.locator("body");
  await app.getByRole("radio").last().check();
  await expect(app.locator("output")).toHaveText("Changed");
  await expect(host).toHaveAttribute("data-edited", "true");
  await app.getByRole("radio").first().check();
  await expect(host).toHaveAttribute("data-edited", "false");
});

for (const control of ["text", "textarea", "checkbox"]) {
  test(`#7032: an unrelated or unchanged write leaves a ${control} edit alone`, async ({
    page,
  }) => {
    const toggle = control === "checkbox";
    const field = control === "textarea" ? "<textarea></textarea>" : `<input type="${control}">`;
    const html = `${field}<button>Save</button><script>
      const note = document.querySelector("input,textarea");
      note.oninput = () => localStorage.setItem("tab", "notes");
      document.querySelector("button").onclick = () => localStorage.setItem("note", note.value);
    </script>`;
    const app = await mount(
      page,
      { html },
      [
        ["tab", control === "textarea" ? "home" : "notes"],
        ["old", "Draft"],
      ],
      { app: { connected: true, keepsValues: true } },
    );
    const input = app.locator("input,textarea");
    if (toggle) await input.check();
    else await input.fill("Draft");
    await input.blur();
    const host = page.locator("body");
    await expect(host).toHaveAttribute("data-editing", "false");
    await expect(host).toHaveAttribute("data-edited", "true");
  });
}

test("#7032: typing back the original text is clean only before a save", async ({ page }) => {
  const html = `<input value="Pear"><button>Save</button><script>
    const note = document.querySelector("input");
    document.querySelector("button").onclick = () => localStorage.setItem("name", note.value);
  </script>`;
  const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
  const host = page.locator("body");
  const note = app.getByRole("textbox");
  await note.fill("Plum");
  await expect(host).toHaveAttribute("data-edited", "true");
  await note.fill("Pear");
  await expect(host).toHaveAttribute("data-edited", "false");
  await note.fill("Plum");
  await app.getByRole("button").click();
  await expect(host).toHaveAttribute("data-kept", /Plum/);
  await note.fill("Pear");
  await note.blur();
  await expect(host).toHaveAttribute("data-editing", "false");
  await expect(host).toHaveAttribute("data-edited", "true");
});

test("#7032: an Add field the page empties is clean after every entry", async ({ page }) => {
  const html = `<input><button>Add</button><script>
    const note = document.querySelector("input");
    document.querySelector("button").onclick = () => {
      localStorage.setItem(note.value, "packed");
      note.value = "";
    };
  </script>`;
  const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
  const host = page.locator("body");
  const note = app.getByRole("textbox");
  for (const item of ["Pear", "Plum"]) {
    await note.fill(item);
    await expect(host).toHaveAttribute("data-edited", "true");
    await app.getByRole("button").click();
    await expect(host).toHaveAttribute("data-kept", new RegExp(item));
    await expect(note).toHaveValue("");
    await expect(host).toHaveAttribute("data-edited", "false");
  }
});

for (const [type, before, after] of [
  ["text", "Before", " a "],
  ["number", "4", "42"],
  ["date", "2025-10-10", "ArrowUp"],
  ["textarea", "First", "Draft"],
] as const) {
  test(`#7032: a ${type} edit survives typing the original value after a storage write`, async ({
    page,
  }) => {
    const field = type === "textarea" ? "<textarea></textarea>" : `<input type="${type}">`;
    const html = `${field}<script>
      const note = document.querySelector("input,textarea");
      note.value = "${before}";
      note.oninput = async () => {
        if (note.localName === "textarea") await Promise.resolve();
        localStorage.setItem("tab", "notes:" + note.value.trim());
      };
    </script>`;
    const app = await mount(page, { html }, [], { app: { connected: true, keepsValues: true } });
    const host = page.locator("body");
    const note = app.locator("input,textarea");
    // Playwright fills dates with a synthetic event. Only a trusted edit counts.
    if (type === "date") await note.press(after);
    else await note.fill(after);
    await note.blur();
    await expect(host).toHaveAttribute("data-kept", /notes:/);
    await expect(host).toHaveAttribute("data-editing", "false");
    await expect(host).toHaveAttribute("data-edited", "true");
    if (type === "date") await note.press("ArrowDown");
    else await note.fill(before);
    await expect(note).toHaveValue(before);
    await note.blur();
    await expect(host).toHaveAttribute("data-kept", new RegExp("notes:" + before));
    await expect(host).toHaveAttribute("data-editing", "false");
    await expect(host).toHaveAttribute("data-edited", "true");
  });
}

test("#6634: an app's page lists its records as they change, and a write resolves once it is in", async ({
  page,
}) => {
  const app = await mount(page, { jsx: tracker }, [], { app: { connected: false } });
  await expect(app.locator("#state")).toHaveText("loading");
  await tellApp(page, {
    appRecords: { reset: true, changed: [set("b", 5, 2)], removed: [], loading: true },
  });
  await tellApp(page, { appRecords: { changed: [set("a", 8, 1)], removed: [] } });
  await expect(app.locator("#state")).toHaveText("away");
  await tellApp(page, { appConnected: true });
  await expect(app.locator("#state")).toHaveText("connected");
  // In the order they were made, whatever order they came in.
  await expect(app.locator("li")).toHaveText(["8 by You", "5 by You"]);

  await app.getByLabel("Reps").fill("12");
  await expect(page.locator("body")).toHaveAttribute("data-kept", '[["draft:reps","\\"12\\""]]');
  await app.getByText("Log").click();
  await expect
    .poll(() => said(page))
    .toEqual([
      {
        clawtratePage: true,
        appWrite: { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 12 } }] },
      },
    ]);
  await expect(app.getByLabel("Reps")).toHaveValue("12");
  await tellApp(page, { appRecords: { changed: [set("c", 12, 3)], removed: [] } });
  await tellApp(page, { appReply: { n: 1, ids: ["c"] } });
  await expect(app.locator("output")).toHaveText("in 12");
  await expect(app.getByLabel("Reps")).toHaveValue("");
  // An empty draft is none.
  await expect(page.locator("body")).toHaveAttribute("data-kept", "[]");

  await app.getByLabel("Remove 5").click();
  await expect
    .poll(async () => (await said(page)).at(-1).appWrite.ops)
    .toEqual([{ op: "remove", id: "b", collection: "sets" }]);
  await tellApp(page, { appRecords: { changed: [], removed: ["b"] } });
  await tellApp(page, { appReply: { n: 2, ids: [] } });
  await expect(app.locator("li")).toHaveText(["8 by You", "12 by You"]);

  await app.getByText("Log").click();
  await tellApp(page, { appReply: { n: 3, error: "The entry was discarded." } });
  await expect(app.locator("output")).toHaveText("The entry was discarded.");
});

test("#7833: a form cleared as its entry is added comes back empty while the entry still waits", async ({
  page,
}) => {
  const jsx = `import { useRecords, useDraft } from "clawtrate/app";
    export default function App() {
      const sets = useRecords("sets");
      const [draft, setDraft] = useDraft("new", {});
      return <main>
        <input aria-label="Reps" value={draft.reps ?? ""} onChange={(event) => setDraft({ reps: event.target.value })}/>
        <button onClick={() => { sets.add({ reps: Number(draft.reps) }); setDraft({}); }}>Log</button>
      </main>;
    }`;
  const app = await mount(page, { jsx }, [], { app: { connected: false } });
  await app.getByLabel("Reps").fill("12");
  await expect(page.locator("body")).toHaveAttribute(
    "data-kept",
    JSON.stringify([["draft:new", '{"reps":"12"}']]),
  );
  await app.getByText("Log").click();
  // No reply yet: the entry waits, and the next start of the page is given nothing of it.
  await expect
    .poll(async () => (await said(page)).at(-1)?.appWrite.ops[0].values)
    .toEqual({ reps: 12 });
  await expect(app.getByLabel("Reps")).toHaveValue("");
  await expect(page.locator("body")).toHaveAttribute("data-kept", "[]");
});

test("#6634: a draft sends just the fields seen on the original item and an id still works", async ({
  page,
}) => {
  const jsx = `import { useRecords, useDraft } from "clawtrate/app";
    export default function App() {
      const sets = useRecords("sets");
      const [draft] = useDraft("edit", null);
      return <main>
        <button onClick={() => sets.update(draft, { reps: 7, note: "Run" })}>Edit</button>
        <button onClick={() => sets.update(draft.id, { reps: 9 })}>By id</button>
      </main>;
    }`;
  const entry = { id: "a", reps: 4, kg: 50 };
  const app = await mount(page, { jsx }, [["draft:edit", JSON.stringify(entry)]], {
    app: { connected: true },
  });
  await tellApp(page, { appRecords: { reset: true, changed: [set("a", 6, 1)], removed: [] } });
  await app.getByText("Edit").click();
  await app.getByText("By id").click();
  await expect
    .poll(async () =>
      (await said(page)).map((msg: { appWrite: { ops: object[] } }) => msg.appWrite.ops[0]),
    )
    .toEqual([
      {
        op: "update",
        id: "a",
        collection: "sets",
        set: { reps: 7, note: "Run" },
        seen: { reps: 4, note: null },
      },
      { op: "update", id: "a", collection: "sets", set: { reps: 9 } },
    ]);
});

test("#6634: an older paint from another device leaves each new control edit in place", async ({
  page,
}) => {
  const html = `<input><textarea></textarea><input type="date"><input type="checkbox">
    <select><option>a</option><option>b</option></select><output></output>
    <script>
      app.subscribe(() => document.querySelector("output").textContent = app.records("sets").items.length);
      document.addEventListener("keydown", event => {
        if (event.isComposing) document.querySelector("output").textContent = event.target.value;
      });
    </script>`;
  const frame = await mount(page, { html }, [], { app: { connected: true } });
  const fields = frame.locator("input, textarea, select");
  await expect(fields).toHaveCount(5);
  // Hold the edits until after the worker's next paint, as if it was already on the way.
  await fields.evaluateAll((elements) => {
    const post = Worker.prototype.postMessage;
    const held: (() => void)[] = [];
    Worker.prototype.postMessage = function (message) {
      held.push(() => this.postMessage(message));
    };
    for (const [i, el] of (elements as HTMLInputElement[]).entries()) {
      if (el.type === "checkbox") el.checked = true;
      else el.value = ["87.5", "茶", "2026-02-01", "", "b"][i]!;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: i === 1 }));
    }
    Worker.prototype.postMessage = post;
    document.addEventListener("keydown", () => held.forEach((send) => send()), {
      once: true,
      capture: true,
    });
  });
  await tellApp(page, { appRecords: { changed: [set("a", 8, 1)], removed: [] } });
  await expect(frame.locator("output")).toHaveText("1");
  await expect(fields.nth(0)).toHaveValue("87.5");
  await expect(fields.nth(1)).toHaveValue("茶");
  await expect(fields.nth(2)).toHaveValue("2026-02-01");
  await expect(fields.nth(3)).toBeChecked();
  await expect(fields.nth(4)).toHaveValue("b");
  await fields.nth(1).dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(frame.locator("output")).toHaveText("茶");
});

test("#6977: Return in a field of an app or a page does what its form's button does, once", async ({
  page,
}) => {
  const form = (start: string, add: string) => `import { useState } from "react";
import { useRecords, Stepper } from "clawtrate/app";
export default function App() {
  ${start}
  const [name, setName] = useState("");
  const [count, setCount] = useState(1);
  const [day, setDay] = useState("2026-02-01");
  const [note, setNote] = useState("");
  const [keys, setKeys] = useState(0);
  const save = (event) => {
    event.preventDefault();
    const values = { name, count, day, note };
    ${add}
    setName("");
  };
  return <main>
    <form onSubmit={save}>
      <label>Item<input value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && setKeys((n) => n + 1)}/></label>
      <Stepper label="Count" value={count} onChange={setCount}/>
      <label>Day<input type="date" value={day} onChange={(e) => setDay(e.target.value)}/></label>
      <label>Note<textarea value={note} onChange={(e) => setNote(e.target.value)}/></label>
      <label>Code<input onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}/></label>
      <button disabled={!name.trim() && count < 5}>Add</button>
    </form>
    <output>{keys}</output>
    <ol>{typeof made === "undefined" ? null : made.map((each, n) => <li key={n}>{JSON.stringify(each)}</li>)}</ol>
  </main>;
}`;
  const kinds = [
    {
      jsx: form('const items = useRecords("items");', "items.add(values);"),
      more: { app: { connected: true } },
      made: async () =>
        (await said(page)).flatMap((each: { appWrite: { ops: { values: object }[] } }) =>
          each.appWrite.ops.map((op) => op.values),
        ),
    },
    {
      jsx: form("const [made, setMade] = useState([]);", "setMade((all) => [...all, values]);"),
      more: {},
      made: async () =>
        (await page.frameLocator("iframe").locator("li").allTextContents()).map((text) =>
          JSON.parse(text),
        ),
    },
  ];
  for (const { jsx, more, made } of kinds) {
    const frame = await mount(page, { jsx }, [], more);
    const item = frame.getByLabel("Item");
    const count = frame.getByRole("spinbutton");
    const note = frame.getByLabel("Note");
    const entry = { name: "", count: 1, day: "2026-02-01", note: "" };
    const all: object[] = [];
    const adds = async (values: object) => {
      all.push({ ...entry, ...values });
      await expect.poll(made).toEqual(all);
    };
    // Real keys in a field that has the focus, with nothing between the last letter and Return.
    await item.click();
    // The button is off while the field is empty.
    await page.keyboard.press("Enter");
    await expect(frame.locator("output")).toHaveText("1");
    await page.keyboard.type("Milk");
    await page.keyboard.press("Enter");
    await adds({ name: "Milk" });
    await expect(item).toHaveValue("");
    await page.keyboard.type("Eggs");
    // The Return that accepts a composed word, as Chrome and as Safari send it.
    for (const composing of [{ isComposing: true }, { keyCode: 229 }])
      await item.dispatchEvent("keydown", { key: "Enter", ...composing });
    await expect(frame.locator("output")).toHaveText("4");
    await expect(item).toHaveValue("Eggs");
    await page.keyboard.press("Enter");
    await adds({ name: "Eggs" });
    // The words stay in these fields, so only the held key's first press may count.
    await count.fill("7");
    for (let n = 0; n < 4; n++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await adds({ count: 7 });
    await note.click();
    await page.keyboard.type("two");
    await page.keyboard.press("Enter");
    await page.keyboard.type("lines");
    await expect(note).toHaveValue("two\nlines");
    // The page cancels this field's Return.
    await frame.getByLabel("Code").press("Enter");
    await frame.getByLabel("Day").press("Enter");
    await adds({ count: 7, note: "two\nlines" });
    await expect(page.locator("body")).not.toHaveAttribute("data-log");
    await expect(page.locator("body")).not.toHaveAttribute("data-error");
  }
});

test("#6634: an old paint cannot uncheck the radio just chosen", async ({ page }) => {
  const frame = await mount(page, {
    html: `<input type="radio" name="lift" checked><input type="radio" name="lift">
    <output></output><script>
      document.addEventListener("keydown", () => document.querySelector("output").textContent = "paint");
    </script>`,
  });
  const radios = frame.getByRole("radio");
  await expect(radios.first()).toBeChecked();
  await radios.last().evaluate((node: HTMLInputElement) => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = () => {};
    node.checked = true;
    node.dispatchEvent(new Event("input", { bubbles: true }));
    Worker.prototype.postMessage = post;
  });
  await frame.locator("output").dispatchEvent("keydown", { key: "x" });
  await expect(frame.locator("output")).toHaveText("paint");
  await expect(radios.last()).toBeChecked();
});

test("#6634: a control that appears without a resize makes a page saveable", async ({ page }) => {
  const frame = await mount(page, {
    html: `<main style="height:200px">Start</main><script>
      document.addEventListener("click", () => document.querySelector("main").innerHTML = "<button>Go</button>");
    </script>`,
  });
  await expect(page.locator("body")).toHaveAttribute("data-controls", "false");
  await frame.locator("main").click();
  await expect(frame.getByRole("button")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-controls", "true");
});

test("#6634: a page that isn't an app has no records, and nothing it sends asks for any", async ({
  page,
}) => {
  const html = `<output></output><script>
    postMessage({ appWrite: { n: 1, ops: [{ op: "remove", id: "a" }] } });
    document.querySelector("output").textContent = typeof app + " " + typeof pageApp;
  </script>`;
  const frame = await mount(page, { html });
  await expect(frame.locator("output")).toHaveText("undefined undefined");
  await tellApp(page, { appRecords: { reset: true, changed: [set("a", 8, 1)], removed: [] } });
  await expect(frame.locator("output")).toHaveText("undefined undefined");
  expect(await said(page)).toEqual([]);
});

test("#6634: an app's page asks for changes of its records alone, and can't flood its host", async ({
  page,
}) => {
  // The words an app's page sends its display, sent by hand: the page is not to be believed.
  const html = `<output></output><script>
    const sets = app.records("sets");
    const ask = (appWrite, more) => postMessage({ appWrite, ...more });
    const values = { reps: 1 };
    const add = { op: "add", collection: "sets", values };
    ask({ n: 1001, appId: "another", ops: [{ ...add, id: "mine", appId: "another" }] }, { command: "purgeApp" });
    ask({ n: 1002, ops: [] });
    ask({ n: 1003, ops: [{ op: "purge", id: "a" }] });
    ask({ n: 1004, ops: [{ ...add, values: { deep: { x: 1 } } }] });
    ask({ n: 1005, ops: [{ ...add, values: { note: "n".repeat(4001) } }] });
    ask({ n: 1006, ops: [{ ...add, values: { "not-a-key": 1 } }] });
    ask({ n: 1007, ops: Array(${MAX_APP_OPS + 1}).fill(add) });
    ask({ n: "1008", ops: [add] });
    ask({ n: 1009, ops: [{ op: "remove", id: "x".repeat(65) }] });
    const large = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["k" + i, "é".repeat(4000)]));
    ask({ n: 1010, ops: Array(${MAX_APP_OPS}).fill({ ...add, values: large }) });
    ask({ n: 1011, ops: [{ op: "update", id: "a", set: values, seen: { reps: {} } }] });
    ask(null); ask(7);
    postMessage({ kept: 7, appRecords: { changed: [] }, appReply: { n: 1, ids: [] } });
    const said = [];
    const tries = [sets.add({ deep: {} }), sets.add({ call() {} })];
    for (let n = 0; n < 250; n++) tries.push(sets.add({ reps: n }));
    for (const each of tries) each.catch((error) => {
      said.push(error.message);
      document.querySelector("output").textContent = said.length + " " + error.message;
    });
  </script>`;
  const frame = await mount(page, { html }, [], { app: { connected: true } });
  await expect(frame.locator("output")).toContainText("This app writes too often.");
  const asked = (await said(page)) as { appWrite: { n: number; ops: object[] } }[];
  expect(asked[0]).toEqual({
    clawtratePage: true,
    appWrite: { n: 1001, ops: [{ op: "add", collection: "sets", values: { reps: 1 } }] },
  });
  expect(asked.slice(1).every(({ appWrite: { n } }) => n < 1000)).toBe(true);
  expect(asked.length).toBeLessThanOrEqual(200);
});

test("#6634: an app given a place of one size fills it with its own background and scrolls inside", async ({
  page,
}) => {
  const jsx = `export default function App() {
    const [count, setCount] = React.useState(1);
    return <main style={{ background: "rgb(16, 32, 48)", padding: 12 }}>
      <button onClick={() => setCount(60)}>More</button>
      {Array.from({ length: count }, (_, n) => <p key={n}>Row {n}</p>)}
    </main>;
  }`;
  const input = { jsx: `import React from "react";\n${jsx}` };
  const app = await mount(page, input, [], { app: { connected: true }, fills: true });
  const sizes = () =>
    app.locator("main").evaluate((main) => ({
      page: main.getBoundingClientRect().height,
      place: innerHeight,
      scrolls: document.documentElement.scrollHeight > innerHeight,
    }));
  await expect.poll(async () => (await sizes()).page).toBe((await sizes()).place);
  expect((await sizes()).scrolls).toBe(false);
  const { place } = await sizes();
  await app.getByText("More").click();
  await expect(app.locator("p")).toHaveCount(60);
  expect(await sizes()).toMatchObject({ place, scrolls: true });
  await app.locator("p").last().scrollIntoViewIfNeeded();
  await expect(app.locator("p").last()).toBeInViewport();
});

test("#6634: a field stays visible when the keyboard takes the bottom of an app", async ({
  page,
}) => {
  const app = await mount(
    page,
    { html: '<div style="height:400px"></div><input><div style="height:300px"></div>' },
    [],
    { app: { connected: true }, fills: true },
  );
  const field = app.locator("input");
  await field.click();
  await page.locator("iframe").evaluate((frame) => (frame.style.height = "200px"));
  await expect(field).toBeInViewport({ ratio: 1 });
});
