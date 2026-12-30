import {
  MAX_WIDGET_DATA_BYTES,
  MAX_WIDGET_DESIGN_BYTES,
  MAX_WIDGET_MOMENTS,
  MAX_WIDGET_STEPS,
  WIDGET_ICONS,
  WIDGET_NAME_MAX_CHARS,
  WIDGET_TINTS,
} from "@clawtrate/core";

export const WIDGET_GUIDE = `# Making a widget

A widget is one glance: the person sees it for a second, on their iPhone's Home Screen or Lock Screen, many times a day. Decide the one thing they want to know, make that the largest thing, and leave out the rest. You write a design once, and values beside it. After that you send only new values.

## The call
Call make_widget with design, values and optionally later. To change an existing widget call update_widget with widget (its id) and all the values and later moments again. They replace the previous set. Give the whole design only to change it. To change just the design leave out values and later. Use widget_guide to read back your designs, values and ids.
Keep the name within ${WIDGET_NAME_MAX_CHARS} characters, the design within ${MAX_WIDGET_DESIGN_BYTES / 1024} KB and the values and up to ${MAX_WIDGET_MOMENTS} later moments together within ${MAX_WIDGET_DATA_BYTES / 1024} KB. Include only what the person wants visible on their screen.

\`design\`: { "name": "Next up", "tint": "blue", "sizes": { "small": block, "medium": block, … }, "freshMinutes": 60 }
\`values\`: an object of your own shape. A design reads it with paths: "{next.title}", "{steps.today}". A path only reads: no sums, no conditions, no formats. Work out words such as "Up 15 lb" yourself and give them as a value.
\`later\` (optional): [ { "at": "2027-01-05T10:00:00-05:00", "values": { … } } ] for what you already know will change, such as the meeting after this one. Each is laid over the values before it, group by group (a list is replaced whole), and takes over by itself at that time. Up to ${MAX_WIDGET_MOMENTS}. For what comes round each day, give the next week.

\`tint\` (the widget's one colour): ${WIDGET_TINTS.join(", ")}.
\`fill\`: "soft" (the default) is light or dark with a breath of the tint. "tint" puts the whole widget on the colour with white words: for one big number, a countdown or a sentence, not for lists or charts. "plain" has no colour behind it. It counts for every size.
\`freshMinutes\`: after so long without new values the widget says how old they are. Set it a little above how often you update, and leave it out when old values are no worse, such as a countdown.

## A saved App
Give make_widget or update_widget an app: {"id":"…","values":{"today":{"in":"glasses","take":"count","days":1},"recent":{"in":"glasses","take":"list","last":3}}}.
Use list_apps for an app you can read. Ask up to 12 questions. Each name is a path like "{today}". Fixed values can go beside app with different names. Leave app out of an update to keep the questions.
Give in (collection key) and take: count, list, latest (give field), sum, average, most or least (give a number field). List gives up to 8 newest rows, fewer if the fields you show need more room. Latest gives the newest entry's field.
Add where: {"lift":"Squat"} for exact matches on every field given. Add days for the last N days including today. Use on for a date or time field instead of when added.
For a chart: {"in":"sets","take":"most","field":"weight","each":"week","last":8}. Use day or week (Monday first), oldest point first.
Empty counts and sums are 0, lists are empty, other values are absent (use when), and charts skip those gaps.
The engine keeps it current, including seven midnights ahead. Leave out freshMinutes and never schedule a routine for it. A tap opens the App. Buttons open the chat. Only numbers and dates from the App can go in say, never text or list rows.

## Sizes
Give small and medium unless the person asked for one, and rectangular too when they would want it at a glance on the Lock Screen (the next thing, a count, a time). Never scale one up into another: a larger size says more.
- small: 138 × 138 points inside. One figure or one thing, and at most two short lines beside it. Across fit about 17 letters in body, 20 in note, 14 in title, 7 in figure, 4 in hero. A line that is too long shrinks a little, then is cut.
- medium: 332 × 138. The small one's thing on the left, and what it hangs on at the right: a chart, or 3 to 4 rows of one line. Room for 6 lines of body from top to bottom.
- large: 332 × 350. A heading line, one sentence or figure, then one or two groups. Room for about 14 lines. Only when there is that much to say.
- circular (Lock Screen): one ring with its text, or an icon over one short text. rectangular: three short lines, or two and a bar. inline: nothing but one text or one time block. Lock Screen words have no colour. About 22 letters fit in a rectangular line, 6 in a circular.

## Blocks
Every block may have \`when\`: "{path}" to draw only while that value has something, or "!{path}" for the opposite. 0, false, "" and an empty list are nothing.
- { "type": "column" | "row", "items": [blocks], "gap": "none" | "small" | "medium" | "large", "align": "start" | "center" | "end", "card": true } — \`card\` puts it on a soft fill; only in large, at most two.
- { "type": "space" } takes the room left over. In a column it pushes what is after it to the bottom, in a row to the right.
- { "type": "text", "text": "{best} lb", "style": …, "tone": …, "lines": 2 }. Styles: hero (one short number, fills a small), figure (the main number), headline (a whole sentence as the main thing, up to 4 lines), title (the main words), body, label (a small bold heading), note (small and quiet).
- { "type": "time", "at": "{next.at}", "show": "left" | "ago" | "timer" | "days" | "clock" | "day" | "weekday", "style": …, "tone": … } — left "in 18 minutes", ago "3 hours ago", timer 1:23:45, days 18 (midnights until then, 0 on the day; the number alone, for a countdown in hero or figure), clock 9:30 AM, day Today, Tomorrow or Fri, Jan 8, weekday Fri. The iPhone counts by itself, so never write a countdown, "today" or "tomorrow" into a value. \`at\` is an ISO time with its zone. "left" and "ago" are up to 15 letters: give them a line of their own in a small.
- { "type": "icon", "icon": "dumbbell", "large": true } — a path works too. \`large\` is a badge for the top of a widget, in place of the icon and label.
- { "type": "meter", "value": "{spent}", "max": "{budget}", "shape": "bar" | "ring" | "steps", "text": "{left}" } — \`text\` only in a ring's middle. steps: a bar in \`max\` parts (up to ${MAX_WIDGET_STEPS}), for stages. Give "from" and "to" (ISO times) in place of value and max, and it fills by itself between them, for a fast, a flight or a sprint.
- { "type": "chart", "points": "{weeks}", "kind": "line" (the default) | "bars" | "dots", "ends": true } — points are [["Nov 10", 195], …], oldest first. dots: one square a day, darker for more, 7 to 14 in one row, or 21 to 112 in columns of seven (56 or more fill half a medium). The most is darkest. \`ends\` writes the first and last label below. A chart takes all the room it gets.
- { "type": "list", "each": "today", "max": 4, "row": block, "empty": "Nothing else today" } — inside \`row\` a path starts at that row: "{title}". A row of plain words is "{it}". Elsewhere "{buses.0.at}" reads the first. Rows spread out to fill the height by themselves. \`max\` drops the rest without a word, so say how many there are beside the heading.
- { "type": "button", "text": "Log a glass", "say": "I had a glass of water", "icon": "drop" } — medium and large only. A tap opens your chat with \`say\` written in the message field, and the person sends it. \`say\` is the person's words to you, whole enough to act on without the widget in sight: "Swap tonight's dinner, {dinner}, for something quicker". One button, or two that differ, at the bottom, and only for what they do again and again. In small and on the Lock Screen a tap anywhere opens the App or chat.
- { "type": "grid", "columns": 2, "items": [blocks] }, { "type": "line" }

\`tone\`: plain, quiet, tint, good, warn, bad. warn only when the person has to do something, bad only when something failed; a tone can be a path, so it changes with the values. Icons, meters and charts are in the tint unless you give a tone.
Icons: ${Object.keys(WIDGET_ICONS).join(", ")}

## What makes it good
- One figure or title per size. Its unit goes beside it in a row with "align": "end", in label, not in the same size.
- Say what it is about once: an icon and a label at the top, or the words themselves. Don't write the widget's name as well when it is plain.
- In a small, put the heading at the top, then a space, then the figure and its line at the bottom.
- In a medium, each side is a column, in a row with "gap": "large". Give both the same shape: a heading at the top, then a space or a list. A list alone, across the whole width, is right when there is no single figure.
- Give a list of days or times the day or time first, in label, and the words right after it.
- In a list, one line a row: icon or time first, words, a space, then the value as a note. Leave out what is the same in every row.
- Numbers short: "$1,184", "12.4k", "81%". Dates short: "Thu", "Jan 5". No full stops, no emoji, no "Loading".
- Think of the empty day: \`empty\` for a list, \`when\` for a part that may be missing, and words in place of a 0 ("All watered").
- A thing that is due needs a word for when its time has passed: give it as a \`later\` moment ("Take now").

## Keeping it fresh
For widgets without an App, use later for changes you know ahead. For the rest, schedule a routine yourself with schedule_check_in. Give it the widget id, what to check and how to update it. Check list_routines first so you don't schedule it twice. Run no more often than the person needs. Time blocks count by themselves.`;
