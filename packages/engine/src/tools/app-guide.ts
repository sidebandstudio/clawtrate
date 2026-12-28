import { APP_ICONS, APP_TINTS } from "../wire/frames.ts";

// How a bot writes an app. It is given only to one that is about to make or revise one, by
// `list_apps` or with a refusal, so no other run pays for it.
export const MAKING = `How to write an app

One React component in \`jsx\`, default export, 80 to 150 lines. It is software a person opens every day, not a page to look at. Everything outside the app's own content is there already: its name and icon stand above it, entries are stored and shared by the engine, and an entry that can't be saved, or is made while not connected, is kept and shown with Try again. So write no title with the app's name, no storage, no sync, no fetch, no error banner and no state library.

import { useState } from "react";
import { useRecords, useDraft } from "clawtrate/app";
const sets = useRecords("sets");   // live, for every device and bot
sets.items      // oldest first: { id, exercise, weight, day, createdAt, updatedAt, by }
sets.loading    // true until the first entries are there: show one quiet line
await sets.add({ exercise, weight }); await sets.update(id, { weight }); await sets.remove(id);
const [draft, setDraft] = useDraft("new", {});  // useState that lasts through a restart; setDraft({}) clears it

What you start from, so write only what differs. Buttons, fields and selects are 44 px high with 16 px text; <label>Weight<input/></label> stands as a field. Classes: on a button primary (filled, one a form) and plain (no box); pills around choices to press, each a button with aria-pressed; step around a button −, <label>Weight, lb<input type="number"/></label> and a button +, for a large number; rows around a list's entries, with grow on what takes the space; quiet for small muted text. Colors are variables: --paper --ink --muted --line --field --accent --on-accent. In your <style>, set them on :root for this subject with light-dark(), such as --accent: light-dark(#2f6b1e, #b6ec6a), and use only them.

Plan it around use
- What the person does most is on screen first and takes the fewest taps, with the likely values filled in: the last weight for that exercise, today, the usual category. Choices are pressed, not typed or picked from a menu, while they are few. After saving it is ready for the next one.
- Right under it, or beside it when wide, is the list or chart it feeds, newest first, by day where days matter. Leave out statistics nobody asked for.
- Each entry can be edited, in the same form or in place, and deleted without a question: the person can undo it. Name such buttons for the entry: aria-label="Delete Bench press, 185 lb".
- With no entries, show the first step itself and one short line on what comes of it.
- Write in the person's own words and units. No filler, no emoji, no welcome.

Make it hold
- <form onSubmit={save}> with a plain <button>, so Enter works, and type="button" on every other button. save calls event.preventDefault(). What is typed is in state: there is no FormData and no reset().
- <input type="number" inputMode="decimal" step="any">, or inputMode="numeric" for whole numbers, and type="date". Turn what is typed into a Number before you add it.
- A day is text: new Date().toLocaleDateString("en-CA") is today, and new Date(day + "T12:00") reads one back. Work totals out; never store them.
- Give long names min-width: 0 and let rows wrap. Put anything wide in a box that scrolls.

Make it look made for this
- At 360 px one column; from about 700 px two, the form about 320 px wide beside the rest; at most about 1000 px, centered. A pane can be 480 px.
- One thing is large, about 50 px: the best lift, or what is left. The rest is quiet. font-variant-numeric: tabular-nums for figures.
- A palette and a typeface that suit the subject, from fonts devices have. No cards inside cards and no shadows; space and thin lines are enough.
- Where entries make a trend or a share, draw it in inline SVG, with role="img", aria-label giving the figures, and vectorEffect="non-scaling-stroke" when it stretches.

No links, dialogs, alert, or anything loaded from outside: nothing of it works.

Then make_app
- icon: ${APP_ICONS.join(", ")}. tint: ${APP_TINTS.join(", ")}.
- collections: a field for each thing worth sorting or adding up. required only where an entry means nothing without it.
- sample: 5 to 10 believable entries over some days for each collection. Only the check sees them.
- check: use the app once, by the words on it. It has await fill("Weight", 190), await press("Log set"), await see("190") and await gone("190").
It opens the app at 360 and 728 px, light and dark, with the sample and empty. If something is wrong it says all of it at once: call it again with only edits.`;

export const REVISING =
  "Change it with revise_app and edits, each a piece of this source found once and what replaces it. " +
  "Keep what works. A new field goes in adds, and entries from before lack it, so allow for null. " +
  "A field never changes its type or goes away: add another and stop showing the old one.";
