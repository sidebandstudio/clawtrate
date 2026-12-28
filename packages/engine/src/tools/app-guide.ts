import { APP_ICONS, APP_TINTS } from "../wire/frames.ts";

// How a bot writes an app. It is given only to one that is about to make or revise one, by
// `list_apps` or `read_app`, so no other run pays for it.
const SHAPE =
  'A collection is {key:"sets",fields:[{key:"weight",type:"number",label:"Weight, lb",required:true}]}. Use short camelCase keys. Types: text, number, yesno (boolean), date (YYYY-MM-DD), time (epoch ms), choice (give options, an array of strings). Labels, one (singular noun on a collection), required and default are optional.';
const SOURCE =
  "Give jsx, html with app.records(key), a path to either in your folder, or edits: [{find,replace}] with each find unique in the last source. After a failed check send only what changes.";

export const MAKING = `How to write an app

Write one short default React component in \`jsx\`. The host shows the app name and icon, syncs entries and keeps failed writes for retry. Skip the title, storage and sync code.

import { useState } from "react";
import { useRecords, useDraft } from "clawtrate/app";
const sets = useRecords("sets");   // live, for every device and bot
sets.items      // oldest first: { id, exercise, weight, day, createdAt, updatedAt, by }
sets.loading    // true until the first entries are there: show one quiet line
await sets.add({ exercise, weight }); await sets.update(id, { weight }); await sets.remove(id);
const [draft, setDraft] = useDraft("new", {});  // useState that lasts through a restart; setDraft({}) clears it

Built in for JSX
- Fields and buttons start at 44 px high with 16 px text. Wrap inputs in labels. Button classes: primary (one per form), plain (no box). Wrap a few choice buttons with aria-pressed in .pills. For a large number put −, <label>Weight, lb<input type="number"/></label> and + buttons around the field in .step.
- .rows lays out each child as a flex row with a thin line between entries. .grow takes the free space. .quiet is small muted text. Colors: --paper --ink --muted --line --field --accent --on-accent. Set only what differs in <style>, e.g. :root{--accent:light-dark(#2f6b1e,#b6ec6a)}.

Design for daily use
- Put the common action first. Default to today, the last weight for that exercise or the usual category. Leave it ready for another entry. Use the person's words and units.
- Show what changes just below, newest first. With no entries put one short hint by the first field. Give a useful figure prominence (about 50 px, tabular-nums). Skip unrelated stats, decoration and nested cards.
- Keep names and amounts together. Give long names overflow-wrap:anywhere and rows 6px vertical padding so wrapped text clears the lines. Use one Edit button per row and put Delete in the edit form. Name repeated buttons, e.g. aria-label="Edit Bench press, 185 lb". Deletion has Undo.
- At 360 px use one column. At 700 px put the form beside the list. Try main{display:grid;gap:24px;padding:16px;max-width:1000px;margin:auto}form{display:grid;gap:12px;align-content:start}@media(min-width:700px){main{grid-template-columns:300px minmax(0,1fr)}}. Give headings 20 px above and 8 px below. Use the same bottom gap under a large figure.
- For a trend use a block SVG about 100 px tall, role="img" and aria-label with the figures. Scale to the actual low and high with a small pixel inset. Mark points and label the ends. Show one value as text until there are two. In SVG set through innerHTML close each tag explicitly, e.g. <path ...></path>. Self-closing tags can nest.

Make it work
- <form onSubmit={save}> with a submit button so Enter works. Other buttons need type="button". Call event.preventDefault(). Use controlled fields and validate in save. No FormData or reset(). Keep the edited id with the draft. Send only changed fields to update.
- Use type="number" inputMode="decimal" step="any" and convert to Number before saving. Use type="date" for a day. Today is new Date().toLocaleDateString("en-CA"). For display format new Date(day + "T12:00") in the person’s locale. Make count labels work for zero, one and many.
- No links, dialogs, alert or external resources.

Then make_app
- Give name, icon, tint and collections. ${SOURCE}
- icon: ${APP_ICONS.join(", ")}. tint: ${APP_TINTS.join(", ")}.
- collections: ${SHAPE} Use required only where an entry means nothing without it.
- sample: an object keyed by collection, each value an array of believable entries, including one long name. Include today when the app uses it. Only the check sees them.
- check: a JavaScript string, e.g. \`await fill("Exercise","Row"); await fill("Weight",190); await press("Log set"); wrote(); await see("Row 190");\`. wrote() requires a write. see and gone check page text, excluding fields.
make_app checks and shares the app itself. Inspect the picture, fix issues with revise_app and say briefly what it does.`;

export const REVISING =
  `Call revise_app with app, note (what changes) and edits. ${SOURCE} ` +
  `In adds give only new collections or fields under their collection key. ${SHAPE} Omitted field settings stay as they were. New required fields need a default. Allow for null on older entries. ` +
  "A field never changes its type or goes away: add another and stop showing the old one.";
