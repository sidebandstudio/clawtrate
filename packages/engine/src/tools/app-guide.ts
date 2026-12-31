import { APP_ICONS, APP_TINTS } from "../wire/frames.ts";

// How a bot writes an app. It is given only to one that is about to make or revise one, by
// `list_apps` or `read_app`, so no other run pays for it.
const SHAPE =
  'A collection is {key:"sets",fields:[{key:"weight",type:"number",label:"Weight, lb",required:true}]}. Short camelCase keys. Types: text, number, yesno (boolean), date (YYYY-MM-DD), time (epoch ms), choice (give options, an array of strings). Labels, one (singular noun on a collection), required and default are optional.';
const SOURCE =
  "Give jsx, html with app.records(key), a path to one in your folder, or edits: [{find,replace}], each find unique in the last source. After a failed check send only what changes.";
const QUIET = "Don't mention files or the browser that checks it.";

const fields = {
  name: "Water",
  icon: "drop",
  tint: "blue",
  collections: [
    {
      key: "drinks",
      fields: [
        { key: "ml", type: "number", required: true },
        { key: "day", type: "date", required: true },
      ],
    },
  ],
  sample: {
    drinks: [
      { ml: 250, day: "2026-06-01" },
      { ml: 350, day: "2026-06-02" },
    ],
  },
  check: 'await fill("Water",375); await press("Log"); wrote(); await see("375 ml");',
};
const jsx = `import { useState } from "react";
import { useRecords, Stepper, today, dayText } from "clawtrate/app";

export default function Water() {
  const drinks = useRecords("drinks");
  const [ml, setMl] = useState(250);
  const day = today();
  const rows = drinks.items;
  const total = rows
    .filter(r => r.day === day)
    .reduce((n, r) => n + r.ml, 0);

  function save(e) {
    e.preventDefault();
    if (ml > 0) drinks.add({ ml, day });
  }

  if (drinks.loading) return <p className="quiet">Loading…</p>;
  return <main className="split">
    <form onSubmit={save}>
      <Stepper label="Water, ml" value={ml} onChange={setMl} step={50}/>
      <button className="primary" disabled={!(ml > 0)}>
        Log water
      </button>
    </form>
    <section>
      <h2>Today</h2>
      <p className="figure">{total} ml</p>
      <h2>Recent drinks</h2>
      {!rows.length && <p className="quiet">Log your first glass.</p>}
      <ul className="rows">
        {rows.slice(-10).reverse().map(r =>
          <li key={r.id}>
            <span className="grow">{dayText(r.day)}</span>
            {r.ml} ml
          </li>
        )}
      </ul>
    </section>
  </main>;
}`;
export const EXAMPLE = { ...fields, jsx };

export const MAKING = `How to write an app

Write it at once, no plan. Copy this shape. Aim under 90 lines and 3.5 KB of JSX. Build only what was asked. Use dollars and pounds unless the person's words suggest otherwise.

Example make_app arguments
${JSON.stringify(fields)}
Also give jsx as a string
${jsx}

Layout and controls
- The host shows the title. No CSS needed. split stacks at 360 px and puts form and section side by side at 700. For logging start with today and last values. For mostly looking (subscriptions, chores) put section first with the figure and list, then form. Most urgent or newest first. Apps are used for months, so show about 50 rows and a Show more button.
- import { useState, useRef, useEffect } from "react" is allowed. Use controlled inputs inside labels. No FormData, reset(), links, dialogs or external resources. Use type="date" for a day. Convert number inputs to Number.
- Other buttons need type="button". Use className="plain" for text only. Name repeated actions with aria-label. For Edit above the form use const form = useRef(null), <form ref={form}> and form.current.scrollIntoView(). Put Delete in the edit form.
- Stepper takes typed values between steps. It gives a number or "" when cleared. Defaults are step 1, min 0. Call today() each render for local YYYY-MM-DD, today(-1) for yesterday. Apps repaint on a new day. dayText(day) gives a short local date.
- Also from "clawtrate/app", <Pills label="Cycle" options={["Monthly","Yearly"]} value={cycle} onChange={setCycle}/> picks one string. <Trend points={rows.map(r => [dayText(r.day),r.ml])} unit="ml"/> shows the latest figure and adds a line at two points. Oldest first, unit optional.

Data
- A widget can show a saved app and follow its entries automatically. Call widget_guide.
- items are live, oldest first, with id, fields, createdAt, updatedAt and by. Always pass the original entry from that list to drinks.update(entry,{ml:300}) and drinks.remove(entry) to protect newer edits. remove(entry) needs a current Clawtrate app on the device. Only named fields change. On add, omit optional fields for defaults ("" also omits numbers and dates). null clears an optional field. add, update and remove return promises that resolve when saved and reject on Discard. Offline entries are kept and sent on reconnect. Undo is under What changed in the app's menu, once open in Apps. Reset the form in the same press that adds, never in then or after await: offline a write can wait for days. Never disable a button waiting for a write.
- For a draft that stays when the person leaves the app and comes back, import useDraft from "clawtrate/app". Quitting Clawtrate loses it, so never say it is saved. const [draft,setDraft] = useDraft("new",{}). Keep the original entry there too, not just its id. setDraft({}) clears it. Do that as you add too, or the form comes back with an entry that already waits.
- Short camelCase keys. Types are text, number, yesno (boolean), date, time (epoch ms), choice (give options, an array of strings). label, one (singular collection noun), required and default are optional.
- icon choices are ${APP_ICONS.join(", ")}. Tints are ${APP_TINTS.join(", ")}.

Check and share
- Only the check sees sample. Include a long name where relevant and today for lists filtered by day. check is a JavaScript string. fill and press match aria-label, button text or field label, exact then first substring. press toggles checkboxes too. see and gone wait for a substring to appear or disappear in page text outside fields. All ignore case and whitespace. wrote() checks for any write so far, even one already checked.
- make_app checks and shares the app. ${SOURCE} Inspect the picture, fix issues with revise_app and answer briefly. Say only what the app shows now. A new app starts empty unless you add entries. ${QUIET}`;

export const REVISING =
  `Call revise_app with app, note (what changes) and edits. ${SOURCE} ` +
  `In adds give only new collections or fields under their collection key. ${SHAPE} Omitted settings stay. New required fields need a default. Allow for null on older entries. ` +
  "Fields never change type or go away: add another and hide the old one. " +
  QUIET;
