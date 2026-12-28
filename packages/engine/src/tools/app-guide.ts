import { APP_ICONS, APP_TINTS } from "../wire/frames.ts";

// How a bot writes an app. It is given only to one that is about to make or revise one, by
// `list_apps` or `read_app`, so no other run pays for it.
const SHAPE =
  'A collection is {key:"sets",fields:[{key:"weight",type:"number",label:"Weight, lb",required:true}]}. Use short camelCase keys. Types: text, number, yesno (boolean), date (YYYY-MM-DD), time (epoch ms), choice (give options, an array of strings). Labels, one (singular noun on a collection), required and default are optional.';
const SOURCE =
  "Give jsx, html with app.records(key), a path to either in your folder, or edits: [{find,replace}] with each find unique in the last source. After a failed check send only what changes.";

export const MAKING = `How to write an app

Write the app at once, no plan. For a simple app aim under 90 lines and 3.5 KB of JSX. Build only what was asked. Improve it later on request. One default React component, no title (the host shows it), no storage or sync code.

import { useRecords, useDraft, Stepper, Pills, Trend, today, dayText } from "clawtrate/app";
const sets = useRecords("sets");
sets.items  // live, oldest first: { id, exercise, weight, day, createdAt, updatedAt, by }
sets.loading  // show one quiet line until ready
const [draft, setDraft] = useDraft("new", {});  // like useState, survives a restart; setDraft({}) clears
sets.add({ exercise, weight }); sets.update(id, { weight }); sets.remove(id);
- Send only changed fields to update, never {}. null clears an optional field. The host offers Undo after remove. Offline the host keeps the entry for Try again. add resolves only once saved, rejects on Discard. Reset the form right away. Never keep a button disabled while waiting for a write.

Built in for JSX
- <Stepper label="Weight, lb" value={weight} onChange={setWeight} step={5}/> allows typing and −/+. Gives a number or "" when cleared. Defaults: step 1, min 0.
- <Pills label="Cycle" options={["Monthly","Yearly"]} value={cycle} onChange={setCycle}/> picks one string.
- <Trend points={rows.map(r => [dayText(r.day), r.weight])} unit="lb"/> shows the latest figure, adding a line with labelled ends from two points. Give [label, number] pairs oldest first. Unit optional.
- today() gives the local YYYY-MM-DD. dayText(day) gives a short local date in words.

Layout included, no CSS needed
- <main className="split"><form onSubmit={save}>…</form><section>…</section></main> stacks at 360 px, side by side at 700. Logging: form first, start with today and last values, stay ready for the next entry. Mostly looking (subscriptions, chores): put section first, with the key figure and list, then form. With no entries give one short hint.
- Use h2, .figure for a large number, .quiet for secondary text. <ul className="rows"> makes each li a flex row with separators. Put the name in .grow and amount at the end. Newest or most urgent first. Use the person's words and units. No extra statistics or nested cards.
- Controls start at 44 px with 16 px text. Wrap fields in labels. One submit button className="primary". Other buttons type="button", className="plain" for text only. If editing, keep the id with the draft. Name repeated buttons (aria-label="Edit Bench press, 185 lb"). Put Delete in the edit form.
- Call event.preventDefault() and validate in save. Controlled fields only, no FormData or reset(). Use type="date" for a day. Convert ordinary number inputs to Number. No links, dialogs, alert or external resources. Colors: --paper --ink --muted --line --field --accent --on-accent.

Then make_app
- Give name, icon, tint and collections. ${SOURCE}
- icon: ${APP_ICONS.join(", ")}. tint: ${APP_TINTS.join(", ")}.
- collections: ${SHAPE} Use required only where an entry means nothing without it.
- sample: an object keyed by collection, each value an array of believable entries, including one long name. Include today when the app uses it. Only the check sees them.
- check: a JavaScript string, e.g. \`await fill("Exercise","Row"); await fill("Weight",190); await press("Log set"); wrote(); await see("Row 190");\`. wrote() requires a write. fill and press match aria-label, button text or field label, exact then first substring. press also toggles a checkbox. see and gone wait for a substring to appear or disappear in page text, excluding fields. All ignore case and extra spaces.
make_app checks and shares the app itself. Inspect the picture, fix issues with revise_app and say briefly what it does.`;

export const REVISING =
  `Call revise_app with app, note (what changes) and edits. ${SOURCE} ` +
  `In adds give only new collections or fields under their collection key. ${SHAPE} Omitted field settings stay as they were. New required fields need a default. Allow for null on older entries. ` +
  "A field never changes its type or goes away: add another and stop showing the old one.";
