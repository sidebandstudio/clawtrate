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
import { checkApp } from "../src/tools/app-check.ts";
import { browserPath } from "../src/tools/page-preview.ts";
import { compileSource } from "../src/tools/page.ts";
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
        await fill("Load", 2); await press("Increase Load"); await see("Row: 2.5");
        await press("A very long"); await see("one line: 2.5");
        await see("12 lb"); await see("First, 9 lb"); await see("Next, 9 lb");
        if (document.querySelectorAll("svg").length !== 1 || document.querySelectorAll("circle").length !== 2)
          throw Error("Expected one marked chart");`,
    });
    expect(result.problems).toEqual([]);
  },
);
