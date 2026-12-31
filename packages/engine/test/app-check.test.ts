// The engine's own look at an app (#6634), in this machine's browser: what passes, and what each
// thing wrong is told as. Skipped where there is no browser.
import { expect, it } from "vitest";
import {
  SHOPPING_COLLECTIONS,
  SHOPPING_HTML,
  shoppingRecords,
  WORKOUT_COLLECTIONS,
  workoutRecords,
  workoutsHtml,
} from "../../../tools/sample-apps.ts";
import { MAKING } from "../src/tools/app-guide.ts";
import { checkApp } from "../src/tools/app-check.ts";
import { browserPath, inTab, previewsRunning } from "../src/tools/page-preview.ts";
import { compileSource, runtime } from "../src/tools/page.ts";
import type { AppCollection, AppValues } from "../src/wire/frames.ts";

const SETS: AppCollection[] = [
  {
    ...{ key: "sets", label: "Sets", one: "set" },
    fields: [
      { key: "exercise", label: "Exercise", type: "text", required: true },
      { key: "weight", label: "Weight, lb", type: "number" },
    ],
  },
];
const SAMPLE = { sets: [{ exercise: "Bench press", weight: 185 }] };
const looked = async (
  kind: "jsx" | "html",
  source: string,
  more: {
    collections?: AppCollection[];
    sample?: Record<string, AppValues[]>;
    check?: string;
  } = {},
) =>
  checkApp(
    {
      ...{ page: await compileSource(kind, source, true), collections: SETS, sample: SAMPLE },
      ...more,
    },
    new AbortController().signal,
  );

/** A form as the guide leads a bot to write one. */
const LOG = `import { useState } from "react";
import { useRecords } from "clawtrate/app";
export default function App() {
  const sets = useRecords("sets");
  const [exercise, setExercise] = useState("");
  const [weight, setWeight] = useState("");
  const [warmup, setWarmup] = useState(false);
  const log = (event) => {
    event.preventDefault();
    sets.add({ exercise, weight: Number(weight) });
  };
  return <main>
    <form onSubmit={log}>
      <label>Exercise<input value={exercise} onChange={(e) => setExercise(e.target.value)} /></label>
      <label>Weight<input inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} /></label>
      <button className="primary">Log set</button>
    </form>
    <label><input type="checkbox" checked={warmup} onChange={e => setWarmup(e.target.checked)}/>Warm up</label>
    {warmup && <p>Ready</p>}
    <ul className="rows">{sets.items.map((set) => <li key={set.id}>{set.exercise} {set.weight}</li>)}</ul>
  </main>;
}`;

it.skipIf(!browserPath())(
  "#6634: the look at an app passes a good one and names everything wrong with another",
  { timeout: 60_000 },
  async () => {
    const valuesOf = (records: { collection: string; values: AppValues }[]) => {
      const sample: Record<string, AppValues[]> = {};
      for (const { collection, values } of records) (sample[collection] ??= []).push(values);
      return sample;
    };
    const now = Date.now();
    for (const [source, collections, records] of [
      [workoutsHtml(), WORKOUT_COLLECTIONS, workoutRecords(now)],
      [SHOPPING_HTML, SHOPPING_COLLECTIONS, shoppingRecords(now)],
    ] as const) {
      const sample = valuesOf(records);
      const { problems, png } = await looked("html", source, { collections, sample });
      expect(problems).toEqual([]);
      expect(png).toMatch(/^iVBOR/);
    }

    const bad = await looked(
      "html",
      `<style>button,input{min-height:0;min-width:0;padding:0;font-size:14px}
        #strip{width:900px} p{color:#aaa;background:#fff}</style>
      <main><p>Faint words</p><div id="strip">Wide</div>
      <input id="weight"><button id="go" style="height:20px">Go</button></main>`,
    );
    const said = bad.problems.join("\n");
    expect(said).toMatch(/The page scrolls sideways: .*#strip.* reaches \d+ px of 360: let it/);
    expect(said).toMatch(/<input\[type=text\]#weight> has no name: put it in a <label>/);
    expect(said).toContain("has 14 px text: an iPhone zooms");
    expect(said).toMatch(/At 360 px: <button#go> "Go" is [\d.]+ by 20 px: make it at least 44/);
    expect(said).toMatch(
      /<p> "Faint words" is #aaaaaa on #ffffff in \w+, 2\.3:1: needs 4\.5:1, such/,
    );

    const thrown = await looked("jsx", "export default () => { throw new Error('No sets'); };");
    expect(thrown.problems.join()).toContain("No sets");
    expect(thrown.png).toBeUndefined();
  },
);

it.skipIf(!browserPath())(
  "#6634: an app's check uses it: a form is sent by its button and by Enter, and what it adds fits the fields",
  { timeout: 60_000 },
  async () => {
    const fill = `await fill("Exercise", "Row"); await fill("Weight", 95);`;
    const pressed = await looked("jsx", LOG, {
      check: `${fill} await press("Log set"); await see("Row 95"); await press("Warm up"); await see("Ready");`,
    });
    expect(pressed.problems).toEqual([]);
    const entered = await looked("jsx", LOG, {
      check: `${fill}
        const enter = isComposing => document.querySelector("input").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
        let sent = 0;
        document.addEventListener("submit", () => sent++);
        enter(true);
        if (sent) throw new Error("Enter submitted while composing.");
        enter(false); await see("Row 95");`,
    });
    expect(entered.problems).toEqual([]);
    const missing = await looked("jsx", LOG, { check: `await press("Save");` });
    expect(missing.problems.join()).toContain(
      'check: nothing is called "Save". There is: log set, warm up.',
    );
    const heavy = await looked("jsx", LOG.replace("Number(", "String("), {
      check: `${fill} await press("Log set");`,
    });
    expect(heavy.problems.join()).toContain("Its add to sets would be refused: ");
  },
);

it.skipIf(!browserPath())(
  "#6634: a check distinguishes typing, showing a result and writing it",
  { timeout: 60_000 },
  async () => {
    const unsaved = LOG.replace("sets.add({ exercise, weight: Number(weight) });", "");
    const fill = 'await fill("Weight", 190); await press("Log set");';
    const field = await looked("jsx", unsaved, { check: fill + 'await see("190");' });
    expect(field.problems.join()).toContain("isn't on the page");
    const fake = await looked("jsx", unsaved.replace("<main>", "<main><p>{weight}</p>"), {
      check: fill + 'await see("190"); wrote();',
    });
    expect(fake.problems.join()).toContain("no entry was written");
    const saved = await looked("jsx", LOG, {
      check: 'await fill("Exercise","Row");' + fill + 'wrote(); await see("Row 190");',
    });
    expect(saved.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: the check refuses an empty update and a removed entry just as the engine does",
  { timeout: 60_000 },
  async () => {
    const update = LOG.replace(
      "sets.add({ exercise, weight: Number(weight) });",
      "sets.update(sets.items[0].id, {});",
    );
    const check = 'await press("Log set");';
    const empty = await looked("jsx", update, { check });
    expect(empty.problems.join()).toContain("An update names the fields");
    const gone = await looked(
      "jsx",
      LOG.replace("sets.add({ exercise, weight: Number(weight) });", 'sets.remove("missing");'),
      { check },
    );
    expect(gone.problems.join()).toContain("That entry was removed.");
  },
);

it.skipIf(!browserPath())(
  "#6634: built-in app controls work in a form with long choices and a flat trend",
  { timeout: 60_000 },
  async () => {
    const source = `import {useState} from "react";
      import {Stepper, Pills, Trend, today, dayText} from "clawtrate/app";
      export default function App() {
        const [n, setN] = useState(1);
        const [lift, pick] = useState("Row");
        const day = today();
        if (!/^\\d{4}-\\d\\d-\\d\\d$/.test(day) || !dayText(day)) throw Error("Missing day");
        return <main className="split">
          <form onSubmit={e => {e.preventDefault(); throw Error("Unexpected submit")}}>
            <Stepper label="Load" value={n} onChange={setN} step={0.5} min={1}/>
            <Pills label="Exercise" options={["Row", "A very long exercise name that needs more than one line", "x".repeat(90)]} value={lift} onChange={pick}/>
            <p>{lift}: {n}</p>
          </form>
          <section>
            <Trend points={[]}/>
            <Trend points={[["Last", 12]]} unit="lb"/>
            <Trend points={[["First", 9], ["Next", 9]]} unit="lb"/>
          </section>
        </main>
      }`;
    const result = await looked("jsx", source, {
      check: `await press("Decrease Load"); await see("Row: 1");
        await fill("Load", 2.25); await see("Row: 2.25"); await press("Increase Load"); await see("Row: 2.75");
        await press("A very long"); await see("one line: 2.75");
        await see("12 lb"); await see("First, 9 lb"); await see("Next, 9 lb");
        if (document.querySelectorAll("svg").length !== 1 || document.querySelectorAll("circle").length !== 2)
          throw Error("Expected one marked chart");`,
    });
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: a check reads neighbouring words and plain buttons keep their space across lines",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useState} from "react";
      export default function App() {
        const [taken, set] = useState(false);
        return <main>
          <span>Vitamin B12</span><button onClick={() => set(true)}>{taken ? "Done" : "Taken"}</button>
          <div style={{width: 180}}>
            {["Bench press","Squat","Bench press","Squat"].map((s,i) =>
              <button key={i} className="plain">{s}</button>)}
          </div>
        </main>
      }`,
      {
        check: `await see("Vitamin B12 Taken"); await press("Ta ken"); await gone("VitaminB12 Taken");
        await see("Vitamin B12 Done");
        const buttons = Array.from(document.querySelectorAll(".plain"));
        for (let i=0; i<15 && !buttons[0].getBoundingClientRect().height; i++) await after();
        const [a,b,c,d] = buttons.map(el => el.getBoundingClientRect());
        if (a.top !== b.top || c.top !== d.top || a.top >= c.top || a.left !== c.left ||
          b.left - a.right < 10 || d.left - c.right < 10) throw Error("Buttons ran together");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: Edit can scroll a form into view below a long list on a phone",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useRef} from "react";
      export default function App() {
        const form = useRef(null);
        return <main className="split">
          <section style={{height:1200}}><button onClick={() => form.current.scrollIntoView()}>Edit</button></section>
          <form ref={form}><label>Name<input /></label></form>
        </main>
      }`,
      {
        check: `const box = () => document.querySelector("form").getBoundingClientRect();
        for (let i=0; i<15 && !box().height; i++) await after();
        if (box().top < innerHeight) throw Error("Expected the form below the screen");
        await press("Edit");
        for (let i=0; i<15 && box().bottom > innerHeight + 1; i++) await after();
        if (box().bottom > innerHeight + 1 || box().top < 0) throw Error("Form still out of view");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: a memoized daily app left open repaints on the new local day without losing the draft",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useState} from "react";
      import {today} from "clawtrate/app";
      export default React.memo(function App({day: own = new Date()}) {
        own.getDay();
        const [text, set] = useState("");
        const [saved, save] = useState("");
        const day = today();
        return <main><p>{day}</p><label>Drink name<input value={text} onChange={e => set(e.target.value)} /></label>
          <button onClick={() => save(text + " on " + day)}>Log</button><p>{saved}</p></main>
      });`,
      {
        check: `await fill("DrinkName", "Water");
        globalThis.Date = class extends Date {
          constructor(...args) { if (args.length) super(...args); else super(2040,0,2,12); }
        };
        await new Promise(resolve => setTimeout(resolve, 1000));
        await see("2040-01-02"); await press("Log"); await see("Water on 2040-01-02");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: today counts local calendar days across daylight saving and leap day",
  { timeout: 60_000 },
  async () => {
    const result = await looked("jsx", LOG, {
      check: `const {today} = ClawtrateApp;
        let now = [2024, 2, 11, 0, 30];
        globalThis.Date = class extends Date {
          constructor(...args) { super(...(args.length ? args : now)); }
        };
        if (today(-1) !== "2024-03-10" || today(-11) !== "2024-02-29") throw Error("Spring");
        now = [2024, 10, 3, 23, 30];
        if (today(-1) !== "2024-11-02" || today(59) !== "2025-01-01") throw Error("Autumn");`,
    });
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: a nested form has room after a list and a blank number uses the default on add",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useRecords} from "clawtrate/app";
      export default function App() {
        const sets = useRecords("sets");
        return <main className="split"><section>
          <ul className="rows">{sets.items.map(r => <li key={r.id}>{r.exercise} {r.weight}</li>)}</ul>
          <form onSubmit={e => {e.preventDefault(); sets.add({exercise:"Row", weight:""})}}>
            <label>Weight<input type="number"/></label>
            <button className="primary">Add</button>
          </form>
        </section></main>
      }`,
      {
        collections: SETS.map((c) => ({
          ...c,
          fields: c.fields.map((f) => (f.key === "weight" ? { ...f, default: 45 } : f)),
        })),
        check: `const box = selector => document.querySelector(selector).getBoundingClientRect();
        for (let i=0; i<15 && !box("button").height; i++) await after();
        if (box("form").top - box("ul").bottom < 12 || box("button").top - box("label").bottom < 12)
          throw Error("Form touches the list or button touches the field");
        await press("Add"); wrote(); await see("Row 45"); wrote();`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: checks wait for records and controls that are slow to appear",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useState, useEffect} from "react";
      import {useRecords} from "clawtrate/app";
      export default function App() {
        const sets = useRecords("sets");
        const [ready, show] = useState(false);
        const [name, set] = useState("");
        const [button, enable] = useState(false);
        useEffect(() => { if (!sets.loading) setTimeout(() => show(true), 250) }, [sets.loading]);
        return ready ? <main>
          <label>Exercise<input value={name} onChange={e => {set(e.target.value); setTimeout(() => enable(true),250)}}/></label>
          {button && <button onClick={() => sets.add({exercise:name})}>Log</button>}
        </main> : <p>Loading</p>
      }`,
      {
        check: `if (globalThis.app.loading) throw Error("Still loading");
        await fill("Exercise","Row"); await press("Log"); wrote();`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: a check refuses to fill a disabled or read-only field",
  { timeout: 60_000 },
  async () => {
    for (const attribute of ["disabled", "readonly"]) {
      const result = await looked(
        "html",
        `<style>input{font-size:16px;height:44px}</style><label>Note<input ${attribute}></label>`,
        {
          check: 'await fill("Note", "Changed");',
        },
      );
      expect(result.problems.join()).toContain(attribute === "disabled" ? "disabled" : "read-only");
    }
  },
);

it.skipIf(!browserPath())(
  "#6634: a check only counts rendered text, including the summary of closed details",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "html",
      `<style>.off{display:none}.quiet{visibility:hidden}select{font-size:16px;height:44px}summary{min-height:44px}</style>
      <p class="off">Off</p><p class="quiet"><span>Quiet</span></p><p hidden>Secret</p>
      <details><summary>More</summary>Inside<span>Extra</span></details>
      <select aria-label="Choice"><option>Option</option></select>`,
      {
        check: `await see("More");
        for (const text of ["Off","Quiet","Secret","Inside","Extra","Option"]) await gone(text);`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: three app checks starting together use at most two browsers",
  { timeout: 60_000 },
  async () => {
    const page = await compileSource("html", "<p>Ready</p>", true);
    const jobs = Array.from({ length: 3 }, () =>
      checkApp({ page, collections: [], sample: {} }, new AbortController().signal),
    );
    await runtime();
    const active = previewsRunning();
    const results = await Promise.all(jobs);
    expect(active).toBe(2);
    expect(results.flatMap((r) => r.problems)).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: Stepper keeps large whole numbers and adds tenths without rounding noise",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useState} from "react";
      import {Stepper} from "clawtrate/app";
      export default function App() {
        const [n,set] = useState(1234567890123);
        return <main><Stepper label="Count" value={n} onChange={set} step={n === 0 ? 1e-13 : n < 1 ? 0.1 : 1}/><p>{n} units</p></main>
      }`,
      {
        check: `await press("Increase Count"); await see("1234567890124 units");
        await fill("Count",0.2); await press("Increase Count"); await see("0.3 units");
        await fill("Count",0); await press("Increase Count"); await see("1e-13 units");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: Trend plots finite values at opposite extremes",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {Trend} from "clawtrate/app";
      export default () => <Trend points={[["Low",-1e308],["Middle",0],["High",1e308]]}/>`,
      {
        check: `const ys = Array.from(document.querySelectorAll("circle"), dot => dot.getAttribute("cy"));
        if (ys.join() !== "92,50,8") throw Error("Heights: " + ys);`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: press waits for a button to become enabled and names one that stays disabled",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "html",
      `<style>button{height:44px}</style><button disabled>Save</button><button disabled>Remove</button>
      <script>const save = document.querySelector("button");
      save.onclick = () => save.textContent = "Saved";
      setTimeout(() => save.disabled = false, 250);</script>`,
      { check: 'await press("Save"); await see("Saved"); await press("Remove");' },
    );
    expect(result.problems.join()).toContain('"Remove" stayed disabled');
  },
);

it.skipIf(!browserPath())(
  "#6634: a check ignores transparent and clipped text but counts text within scrolling reach",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "html",
      `<div style="opacity:0"><span>Transparent</span></div>
      <div style="overflow:hidden;height:20px"><div style="padding-top:50px">Below</div></div>
      <div style="overflow:clip;width:20px"><span style="display:block;width:80px;margin-left:60px">Beside</span></div>
      <div style="overflow:auto;height:20px"><div style="padding-top:50px">Scrollable</div></div>
      <div style="margin-top:1000px">Further down</div>`,
      {
        check:
          'await see("Scrollable"); await see("Further down"); await gone("Transparent"); await gone("Below"); await gone("Beside");',
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: Stepper never rounds a real step back to the starting value",
  { timeout: 60_000 },
  async () => {
    const result = await looked(
      "jsx",
      `import {useState} from "react";
      import {Stepper} from "clawtrate/app";
      export default function App() {
        const [n,set] = useState(1);
        return <main><Stepper label="Count" value={n} onChange={set} step={2e-16}/><p>{n} units</p></main>
      }`,
      { check: 'await press("Increase Count"); await see("1.0000000000000002 units");' },
    );
    expect(result.problems).toEqual([]);
  },
);

it("#6634: the guide keeps the entry as seen in an edit draft", () => {
  expect(MAKING).toContain("drinks.update(entry,");
  expect(MAKING).toContain("drinks.remove(entry)");
  expect(MAKING).toContain("Keep the original entry");
});

it("#7420: the guide says that quitting Clawtrate loses what is typed and not added", () => {
  expect(MAKING).toContain("Quitting Clawtrate loses it, so never say it is saved.");
  expect(MAKING).not.toMatch(/survives? (a )?restart/);
});

it("#7833: the guide clears a form and its draft as the entry is added, not once it is saved", () => {
  expect(MAKING).toContain(
    "Reset the form in the same press that adds, never in then or after await",
  );
  expect(MAKING).toMatch(/setDraft\(\{\}\) clears it\. Do that as you add too/);
});

it.skipIf(!browserPath())(
  "#6634: the check host rejects a draft that would overwrite a newer field",
  { timeout: 60_000 },
  async () => {
    const { check } = await runtime();
    const look = { width: 360, height: 780, dark: false };
    const frame = `<script>
      const tell = data => parent.postMessage({clawtratePage:true,...data},"*");
      const change = (n, weight) => tell({appWrite:{n,ops:[
        {op:"update",id:"row",set:{weight},seen:{weight:null}}
      ]}});
      onmessage = ({data:{appReply,inspectPage}}) => {
        if (inspectPage) tell({inspected:[]});
        if (!appReply) return;
        if (appReply.n === 1 && !appReply.error) change(2,200);
        else if (appReply.n === 2 && appReply.error) tell({height:80});
        else tell({error:"The host rejected the first write or accepted the stale edit."});
      };
      change(1,185);
    </script>`;
    const result = await inTab(browserPath()!, look, new AbortController().signal, ({ run }) =>
      run<{ errors: string[]; writes: unknown[] }>(
        check.host,
        {
          frame,
          views: [{ ...look, x: 0, y: 0 }],
          collections: SETS,
          canvas: { light: "#ffffff" },
          records: [{ id: "row", collection: "sets", values: { exercise: "Row" } }],
        },
        "errors",
      ),
    );
    expect(result.errors).toEqual([]);
    expect(result.writes).toHaveLength(1);
  },
);

it.skipIf(!browserPath())(
  "#6634: an app log cannot finish a probe that is still running",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      '<p>Ready</p><script>console.log("app-check-completed")</script>',
      {
        check: 'await new Promise(resolve=>setTimeout(resolve,800)); throw Error("Probe failed");',
      },
    );
    expect(result.problems.join()).toContain("Probe failed");
  },
);

it.skipIf(!browserPath())(
  "#6634: an input button has its value as its name",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      '<input type="button" value="Save" style="height:44px;font-size:16px">',
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: the check names and presses native input buttons by value",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      `<input type="button" value="Save" style="height:44px;font-size:16px"><p>Ready</p>
    <script>document.querySelector("input").onclick = () => document.querySelector("p").textContent = "Done"</script>`,
      { check: 'await press("Save"); await see("Done");' },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: pressing a radio in a check clears only its group before the click",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      `<style>label{display:block;height:44px}</style><label><input type="radio" name="one" checked>First</label>
    <label><input type="radio" name="one">Second</label><label><input type="radio" name="two" checked>Other</label>
    <form><label><input type="radio" name="one" checked>Elsewhere</label></form>`,
      {
        check: `const radios = [...document.querySelectorAll("input")];
    let state;
    radios[1].onclick=()=>state=radios.map(r=>r.checked).join();
    await press("Second");
    if(state!=="false,true,true,true") throw Error("Selection: "+state);`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: submit defaults follow cancellation, even when propagation stops",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      `<style>input,button{font-size:16px;height:44px}</style><form><label>Name<input></label><button>Save</button></form>`,
      {
        check: `let sent=0;
    const button=document.querySelector("button");
    document.addEventListener("submit",()=>sent++);
    document.addEventListener("click",e=>e.preventDefault(),{once:true});
    await press("Save");
    if(sent) throw Error("Submitted before cancellation");
    button.addEventListener("click",e=>e.stopPropagation());
    await press("Save");
    if(sent!==1) throw Error("Stopping propagation cancelled submit");
    document.addEventListener("keydown",e=>e.preventDefault());
    document.querySelector("input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));
    if(sent!==1) throw Error("Cancelled Enter submitted");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6977: Enter in a field that has the focus sends an app's form once, also while the key is held",
  { timeout: 60_000 },
  async () => {
    const result = await looked("jsx", LOG, {
      check: `await fill("Exercise", "Row"); await fill("Weight", 95);
        let sent = 0;
        document.addEventListener("submit", () => sent++);
        for (const field of document.querySelectorAll("form input")) {
          field.focus();
          field.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
          for (const repeat of [false, true, true])
            field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat }));
        }
        if (sent !== 2) throw new Error("Sent " + sent + " times.");
        wrote(); await see("Row 95");`,
    });
    expect(result.problems).toEqual([]);
  },
);

it.skipIf(!browserPath())(
  "#6634: Enter never presses Save where it is disabled, or from another button",
  { timeout: 60000 },
  async () => {
    const result = await looked(
      "html",
      `<style>input,button{font-size:16px;height:44px}</style><form><label>Name<input></label><fieldset><button disabled>Save</button></fieldset></form>`,
      {
        check: `let clicked=false;
    document.querySelector("button").onclick=()=>clicked=true;
    const enter=()=>document.querySelector("input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    enter();
    const save=document.querySelector("button");
    save.removeAttribute("disabled");
    const set=document.querySelector("fieldset");
    set.setAttribute("disabled","");
    enter();
    if(clicked) throw Error("Clicked disabled button");
    set.removeAttribute("disabled");
    document.querySelector("input").type="button";
    enter();
    if(clicked) throw Error("Pressed Save from another button");
    document.querySelector("input").type="text";
    enter();
    if(!clicked) throw Error("Enter pressed nothing");`,
      },
    );
    expect(result.problems).toEqual([]);
  },
);
