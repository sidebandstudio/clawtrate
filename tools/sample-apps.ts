// Two apps as a bot makes them (#6634), each its collections, its page and records to run it with: a
// workout tracker and a shopping list. A page is written as a bot writes one: plain HTML whose
// script reads `app.records(...)`. Everything here is made up. Shared by the fixture mode, the
// visual checks and the iPhone's samples.
import type { AppCollection, AppRecord, AppValues } from "../packages/core/src/apps.ts";

const STYLE = `
:root{--line:color-mix(in srgb,var(--foreground) 12%,transparent);--soft:color-mix(in srgb,var(--foreground) 6%,transparent);--press:color-mix(in srgb,var(--foreground) 12%,transparent)}
body{font:15px/1.45 system-ui,sans-serif;background:var(--background);color:var(--foreground)}
h2{margin:0;font-size:15px;font-weight:600}
p,ul,ol{margin:0;padding:0;list-style:none}
button,input{border:0;border-radius:12px;background:none;min-height:44px}
button{background:var(--soft);font-weight:500;transition:background .12s,transform .12s}
button:hover{background:var(--press)}
button:active{transform:scale(.97)}
button:focus-visible,input:focus-visible,svg:focus-visible{outline:2px solid var(--pop);outline-offset:2px}
.main{background:var(--pop);color:var(--on-pop);font-weight:600}
.main:hover{background:color-mix(in srgb,var(--pop) 88%,var(--foreground))}
.main:disabled{background:var(--soft);color:var(--muted-foreground);cursor:default}
.mute{color:var(--muted-foreground)}
.small{font-size:13px}
[hidden]{display:none!important}
`;

export const WORKOUT_COLLECTIONS: AppCollection[] = [
  {
    key: "sets",
    label: "Sets",
    one: "set",
    fields: [
      {
        key: "exercise",
        label: "Exercise",
        type: "choice",
        required: true,
        options: ["Squat", "Bench", "Deadlift", "Press", "Row"],
      },
      { key: "weight", label: "Weight in kg", type: "number", required: true },
      { key: "reps", label: "Reps", type: "number", required: true },
      { key: "date", label: "Date", type: "date", required: true },
    ],
  },
];

/** The tracker's page. `now` fixes what day it is, for a check: the page's own clock is the real one. */
export const workoutsHtml = (now?: number) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Workouts</title><style>${STYLE}
:root{--pop:light-dark(#4b7710,#a5d955);--on-pop:light-dark(#fff,#18230a)}
main{display:grid;grid-template:"pick pick" auto "best log" auto "past log" 1fr/minmax(0,1fr) 280px;gap:24px 36px;max-width:1040px;margin:0 auto;padding:20px 24px 28px}
#pick{grid-area:pick;display:flex;flex-wrap:wrap;gap:6px}
#pick button{padding:0 16px;border-radius:22px;background:none;color:var(--muted-foreground)}
#pick button:hover{background:var(--soft)}
#pick button[aria-pressed=true]{background:var(--foreground);color:var(--background);font-weight:600}
#best{grid-area:best;min-width:0}
.figure{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 14px;margin:2px 0 14px}
.figure b{font-size:52px;line-height:1.1;font-weight:650;letter-spacing:-.035em}
.figure b small{font-size:20px;font-weight:500;letter-spacing:0;margin-left:5px;color:var(--muted-foreground)}
#plot{position:relative;height:210px}
#plot svg{display:block;width:100%;height:210px;border-radius:12px;touch-action:pan-y;overflow:visible}
#plot text{font-size:12px;fill:var(--muted-foreground);font-variant-numeric:tabular-nums}
#tip{position:absolute;top:-6px;padding:6px 10px;border-radius:10px;background:var(--foreground);color:var(--background);font-size:13px;white-space:nowrap;pointer-events:none;transform:translateX(-50%)}
#tip b{font-weight:600}
.none{display:grid;place-content:center;height:100%;padding:0 24px;border-radius:18px;text-wrap:balance;background:var(--soft);text-align:center;color:var(--muted-foreground)}
#log{grid-area:log;align-self:start;display:grid;gap:20px}
#form{display:grid;gap:10px;padding:14px;border-radius:20px;background:var(--soft)}
.step{display:grid;grid-template-columns:48px 1fr 48px;align-items:center;gap:4px}
.step label{display:grid;justify-items:center;font-size:13px;color:var(--muted-foreground)}
.step input{width:100%;min-height:46px;padding:0;text-align:center;font-size:32px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:var(--foreground)}
.step button{height:48px;border-radius:24px;font-size:22px;line-height:1}
#save{height:48px;border-radius:24px;margin-top:4px}
#said{text-align:center;color:var(--muted-foreground);font-size:13px}
#week{display:grid;grid-template-columns:repeat(7,1fr);margin-top:10px;text-align:center;font-size:12px;color:var(--muted-foreground)}
#week i{display:block;width:26px;height:26px;margin:4px auto 0;border-radius:50%;background:var(--soft)}
#week i.on{background:var(--pop)}
#week i.now:not(.on){box-shadow:inset 0 0 0 2px var(--line)}
#today li{display:flex;align-items:center;gap:8px;min-height:44px;border-bottom:1px solid var(--line)}
#today li:last-child{border:0}
#today span{flex:1}
#today b,#days b{font-weight:500;font-variant-numeric:tabular-nums}
#today button{width:44px;margin-right:-12px;background:none;color:var(--muted-foreground);font-size:18px}
#today button:hover{color:var(--foreground)}
#past{grid-area:past;min-width:0}
#days{margin-top:6px}
#days li{display:flex;gap:16px;padding:11px 0;border-bottom:1px solid var(--line)}
#days li>span{flex:none;width:84px;color:var(--muted-foreground)}
#days div{display:flex;flex-wrap:wrap;gap:2px 18px}
#all{margin-top:10px;padding:0 16px;border-radius:22px}
@media(max-width:640px){
main{grid-template:"pick" auto "log" auto "best" auto "past" auto/minmax(0,1fr);gap:20px;padding:14px 16px 24px}
#pick{gap:0;margin-right:-8px}
#pick button{padding:0 11px}
#plot.empty{height:112px}
}
</style></head><body><main>
<div id="pick" role="group" aria-label="Exercise"></div>
<section id="best"><p class="mute" id="what">One-rep max, estimated</p><div class="figure" id="figure"><b id="now"></b><span class="mute" id="since"></span></div><div id="plot"></div></section>
<section id="log">
<div id="form">
<div class="step"><button data-by="-2.5" data-of="weight" aria-label="Less weight">−</button><label>Weight, kg<input id="weight" inputmode="decimal"></label><button data-by="2.5" data-of="weight" aria-label="More weight">+</button></div>
<div class="step"><button data-by="-1" data-of="reps" aria-label="Fewer reps">−</button><label>Reps<input id="reps" inputmode="numeric"></label><button data-by="1" data-of="reps" aria-label="More reps">+</button></div>
<button id="save" class="main">Log set</button>
<p id="said" role="status" hidden></p>
</div>
<div><h2 id="count"></h2><div id="week" role="img"></div></div>
<div id="now-box" hidden><h2>Today</h2><ul id="today"></ul></div>
</section>
<section id="past" hidden><h2>Earlier</h2><ol id="days"></ol><button id="all" hidden></button></section>
</main>
<script>
const clock = () => new Date(${now ?? ""});
const sets = app.records("sets");
const NAMES = ["Squat", "Bench", "Deadlift", "Press", "Row"];
const START = { Squat: [60, 5], Bench: [40, 5], Deadlift: [80, 5], Press: [25, 5], Row: [40, 8] };
const el = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const dayOf = (at) => at.getFullYear() + "-" + pad(at.getMonth() + 1) + "-" + pad(at.getDate());
const dateOf = (day) => new Date(day + "T12:00:00");
const short = (day) => dateOf(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const kg = (n) => String(Math.round(n * 10) / 10);
const max = ({ weight, reps }) => (reps === 1 ? weight : weight * (1 + reps / 30));
let exercise = NAMES.includes(localStorage.getItem("exercise")) ? localStorage.getItem("exercise") : NAMES[0];
let every = false;
let points = [];
let at = -1;
let width = 0;

el("pick").innerHTML = NAMES.map((name) => "<button>" + name + "</button>").join("");
const picks = Array.from(el("pick").children);

function fill() {
  const last = sets.items.findLast((set) => set.exercise === exercise);
  const [weight, reps] = last ? [last.weight, last.reps] : START[exercise];
  el("weight").value = localStorage.getItem("weight") || kg(weight);
  el("reps").value = localStorage.getItem("reps") || String(reps);
}
function keep(key, value) {
  if (value) localStorage.setItem(key, value);
  else localStorage.removeItem(key);
}
function say(words) {
  el("said").textContent = words;
  el("said").hidden = !words;
}

function draw() {
  const today = dayOf(clock());
  const mine = sets.items.filter((set) => set.exercise === exercise);
  const days = new Map();
  for (const set of mine) days.set(set.date, [...(days.get(set.date) || []), set]);
  const order = Array.from(days.keys()).sort();
  points = order.slice(-24).map((day) => {
    const top = days.get(day).reduce((a, b) => (max(b) > max(a) ? b : a));
    return { day, top, value: max(top) };
  });
  picks.forEach((pick) => pick.setAttribute("aria-pressed", String(pick.textContent === exercise)));
  const last = points.at(-1);
  el("what").hidden = el("figure").hidden = !last;
  el("now").innerHTML = last ? Math.round(last.value) + "<small>kg</small>" : "";
  const gained = last ? Math.round(last.value) - Math.round(points[0].value) : 0;
  el("since").textContent =
    points.length < 2 ? "" : (gained > 0 ? "Up " + gained + " kg" : gained < 0 ? "Down " + -gained + " kg" : "Level") + " since " + short(points[0].day);
  at = -1;
  plot();

  const monday = clock();
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const trained = new Set(sets.items.map((set) => set.date));
  let count = 0;
  el("week").innerHTML = Array.from("MTWTFSS", (letter, i) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + i);
    const on = trained.has(dayOf(day));
    if (on) count++;
    return "<span>" + letter + '<i class="' + (on ? "on" : "") + (dayOf(day) === today ? " now" : "") + '"></i></span>';
  }).join("");
  const words = count === 0 ? "No workouts this week" : count + (count === 1 ? " workout this week" : " workouts this week");
  el("count").textContent = words;
  el("week").setAttribute("aria-label", words);

  const done = sets.items.filter((set) => set.date === today);
  el("now-box").hidden = done.length === 0;
  el("today").innerHTML = done
    .map((set) => "<li><span>" + set.exercise + "</span><b>" + kg(set.weight) + " kg × " + set.reps + '</b><button data-remove="' + set.id + '" aria-label="Remove ' + set.exercise + " " + kg(set.weight) + " kg × " + set.reps + '">×</button></li>')
    .join("");

  const earlier = order.filter((day) => day !== today).reverse();
  el("past").hidden = earlier.length === 0;
  el("days").innerHTML = earlier
    .slice(0, every ? undefined : 5)
    .map((day) => "<li><span>" + short(day) + "</span><div>" + days.get(day).map((set) => "<b>" + kg(set.weight) + " × " + set.reps + "</b>").join("") + "</div></li>")
    .join("");
  el("all").hidden = earlier.length <= 5;
  el("all").textContent = every ? "Show fewer" : "Show all " + earlier.length;
}

function plot() {
  const box = el("plot");
  box.className = points.length === 0 ? "empty" : "";
  if (points.length === 0) {
    box.innerHTML = '<div class="none">' + (sets.loading ? "Loading…" : "Your " + exercise.toLowerCase() + " strength over time shows here after your first set.") + "</div>";
    return;
  }
  if (!width) return;
  const [left, right, top, bottom] = [34, 10, 24, 184];
  const values = points.map(({ value }) => value);
  const spread = Math.max(...values) - Math.min(...values);
  const step = [5, 10, 20, 50, 100].find((each) => spread / each <= 3) || 200;
  const low = Math.floor((Math.min(...values) - step / 4) / step) * step;
  const high = Math.max(low + step, Math.ceil(Math.max(...values) / step) * step);
  const first = dateOf(points[0].day).getTime();
  const span = Math.max(1, dateOf(points.at(-1).day).getTime() - first);
  const x = (day) => (points.length === 1 ? (left + width - right) / 2 : left + ((dateOf(day).getTime() - first) / span) * (width - left - right));
  const y = (value) => bottom - ((value - low) / (high - low)) * (bottom - top);
  for (const point of points) [point.x, point.y] = [x(point.day), y(point.value)];
  let lines = "";
  for (let value = low; value <= high; value += step)
    lines += '<line x1="' + left + '" x2="' + (width - right) + '" y1="' + y(value) + '" y2="' + y(value) + '" stroke="var(--line)"></line><text x="0" y="' + (y(value) + 4) + '">' + value + "</text>";
  const ends = points.length === 1 ? [[points[0], "middle"]] : [[points[0], "start"], [points.at(-1), "end"]];
  const dates = ends.map(([point, anchor]) => '<text x="' + point.x + '" y="206" text-anchor="' + anchor + '">' + short(point.day) + "</text>").join("");
  const path = points.map((point, i) => (i ? "L" : "M") + point.x.toFixed(1) + " " + point.y.toFixed(1)).join("");
  const area = path + "L" + points.at(-1).x.toFixed(1) + " " + bottom + "L" + points[0].x.toFixed(1) + " " + bottom + "Z";
  const shown = points[at] || points.at(-1);
  const cross = at < 0 ? "" : '<line x1="' + shown.x + '" x2="' + shown.x + '" y1="' + top + '" y2="' + bottom + '" stroke="var(--muted-foreground)"></line>';
  const said = (point) => Math.round(point.value) + " kg on " + short(point.day) + ", from " + kg(point.top.weight) + " kg × " + point.top.reps;
  const svg = '<path d="' + area + '" fill="var(--pop)" opacity=".1"></path>' + lines + dates + cross + '<path d="' + path + '" fill="none" stroke="var(--pop)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path><circle cx="' + shown.x + '" cy="' + shown.y + '" r="5" fill="var(--pop)" stroke="var(--background)" stroke-width="2"></circle>';
  if (!box.querySelector("svg")) box.innerHTML = '<svg role="img" tabindex="0"></svg><div id="tip" hidden></div>';
  const chart = box.querySelector("svg");
  chart.innerHTML = svg;
  chart.setAttribute("aria-label", exercise + ", one-rep max: " + said(shown));
  const tip = el("tip");
  tip.hidden = at < 0;
  if (at >= 0) {
    tip.innerHTML = "<b>" + Math.round(shown.value) + " kg</b> " + short(shown.day) + ", " + kg(shown.top.weight) + " × " + shown.top.reps;
    tip.style.left = Math.min(width - 84, Math.max(84, shown.x)) + "px";
  }
}
function look(next) {
  if (next === at) return;
  at = next;
  plot();
}

const number = (id) => Number(el(id).value.replace(",", "."));
async function save() {
  const weight = number("weight");
  const reps = number("reps");
  if (!el("weight").value || !(weight >= 0 && weight <= 1000)) return say("Enter a weight up to 1000 kg.");
  if (!Number.isInteger(reps) || reps < 1 || reps > 100) return say("Enter 1 to 100 reps.");
  say("");
  const button = el("save");
  button.disabled = true;
  button.textContent = app.connected ? "Saving…" : "Not saved yet";
  try {
    await sets.add({ exercise, weight, reps, date: dayOf(clock()) });
    if (number("weight") === weight) keep("weight", "");
    if (number("reps") === reps) keep("reps", "");
  } catch (error) {
    say(error.message);
  }
  button.disabled = false;
  button.textContent = "Log set";
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (picks.includes(button)) {
    exercise = button.textContent;
    keep("exercise", exercise);
    keep("weight", "");
    keep("reps", "");
    every = false;
    say("");
    fill();
    draw();
  } else if (button.dataset.of) {
    const id = button.dataset.of;
    const next = Math.max(id === "reps" ? 1 : 0, (number(id) || 0) + Number(button.dataset.by));
    el(id).value = kg(next);
    keep(id, el(id).value);
  } else if (button.dataset.remove) sets.remove(button.dataset.remove).catch((error) => say(error.message));
  else if (button.id === "all") {
    every = !every;
    draw();
  } else if (button.id === "save") save();
});
for (const id of ["weight", "reps"]) {
  el(id).addEventListener("input", () => keep(id, el(id).value));
  el(id).addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && !el("save").disabled) save();
  });
}
const nearest = (event) => {
  const x = event.clientX - el("plot").getBoundingClientRect().left;
  let best = -1;
  points.forEach((point, i) => {
    if (best < 0 || Math.abs(point.x - x) < Math.abs(points[best].x - x)) best = i;
  });
  look(best);
};
el("plot").addEventListener("pointermove", nearest);
el("plot").addEventListener("pointerdown", nearest);
el("plot").addEventListener("pointerleave", () => look(-1));
el("plot").addEventListener("keydown", (event) => {
  const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!by || !points.length) return;
  event.preventDefault();
  look(Math.min(points.length - 1, Math.max(0, (at < 0 ? points.length - 1 : at) + by)));
});
new ResizeObserver(([entry]) => {
  if (Math.abs(entry.contentRect.width - width) < 1) return;
  width = entry.contentRect.width;
  plot();
}).observe(el("plot"));
let filled = false;
app.subscribe(() => {
  if (!sets.loading && !filled) {
    filled = true;
    fill();
  }
  draw();
});
fill();
draw();
</script></body></html>`;

export const SHOPPING_COLLECTIONS: AppCollection[] = [
  {
    key: "items",
    label: "Items",
    one: "item",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "got", label: "In the basket", type: "yesno", default: false },
    ],
  },
];

export const SHOPPING_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Shopping list</title><style>${STYLE}
:root{--pop:light-dark(#1f7a43,#58c26f);--on-pop:light-dark(#fff,#08210f)}
main{max-width:560px;margin:0 auto;padding:20px 20px 28px}
.add{display:flex;gap:8px;margin-bottom:14px}
.add input{flex:1;min-width:0;height:48px;padding:0 16px;border-radius:14px;background:var(--soft);font-size:16px}
.add button{height:48px;padding:0 22px;border-radius:24px}
li{display:flex;align-items:center;border-bottom:1px solid var(--line)}
label{flex:1;display:flex;align-items:center;gap:14px;min-height:52px;font-size:16px;cursor:pointer;overflow-wrap:anywhere}
input[type=checkbox]{flex:none;appearance:none;display:grid;place-content:center;width:26px;height:26px;min-height:0;margin:0;border-radius:50%;box-shadow:inset 0 0 0 2px var(--line);cursor:pointer}
input[type=checkbox]:checked{background:var(--pop);box-shadow:none}
input[type=checkbox]:checked::after{content:"";width:6px;height:11px;margin-top:-3px;border:solid var(--on-pop);border-width:0 2.5px 2.5px 0;transform:rotate(45deg)}
.got span{color:var(--muted-foreground);text-decoration:line-through}
li button{width:44px;background:none;color:var(--muted-foreground);font-size:18px}
h2{margin:24px 0 4px;font-size:13px;color:var(--muted-foreground)}
.none{padding:36px 0;text-align:center;color:var(--muted-foreground)}
</style></head><body><main>
<div class="add"><input id="name" aria-label="Item" placeholder="Add an item" maxlength="80"><button id="add" class="main">Add</button></div>
<p id="said" role="status" class="mute small" hidden></p>
<ul id="left"></ul><p id="none" class="none" hidden></p><h2 id="heading" hidden></h2><ul id="got"></ul>
</main>
<script>
const items = app.records("items");
const el = (id) => document.getElementById(id);
const rows = new Map();
function row(item) {
  if (!rows.has(item.id)) {
    const li = document.createElement("li");
    li.innerHTML = '<label><input type="checkbox"><span></span></label><button>×</button>';
    li.querySelector("input").addEventListener("change", (event) =>
      items.update(item.id, { got: event.target.checked }).catch(said).finally(draw));
    li.querySelector("button").addEventListener("click", () => items.remove(item.id).catch(said));
    rows.set(item.id, li);
  }
  const li = rows.get(item.id);
  li.className = item.got ? "got" : "";
  li.querySelector("input").checked = item.got;
  li.querySelector("span").textContent = item.name;
  li.querySelector("button").setAttribute("aria-label", "Remove " + item.name);
  return li;
}
function said(error) {
  el("said").textContent = error ? error.message : "";
  el("said").hidden = !error;
}
function draw() {
  const got = items.items.filter((item) => item.got);
  const left = items.items.filter((item) => !item.got);
  el("left").replaceChildren(...left.map(row));
  el("got").replaceChildren(...got.map(row));
  el("heading").hidden = got.length === 0;
  el("heading").textContent = got.length + " in the basket";
  el("none").hidden = left.length > 0;
  el("none").textContent = items.loading ? "Loading…" : got.length ? "That’s everything." : "Nothing on the list yet.";
}
async function add() {
  const name = el("name").value.trim();
  if (!name || el("add").disabled) return;
  said();
  el("add").disabled = true;
  try {
    await items.add({ name });
    if (el("name").value.trim() === name) {
      el("name").value = "";
      localStorage.removeItem("name");
    }
  } catch (error) {
    said(error);
  }
  el("add").disabled = false;
}
el("add").addEventListener("click", add);
el("name").value = localStorage.getItem("name") || "";
el("name").addEventListener("input", () => localStorage.setItem("name", el("name").value));
el("name").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) add();
});
app.subscribe(draw);
draw();
</script></body></html>`;

const DAY = 86_400_000;
const dayOf = (at: number) => {
  const day = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
};

const you = { kind: "person", you: true } as const;
const recordsOf = (collection: string, rows: { at: number; values: AppValues }[]): AppRecord[] =>
  rows.map(({ at, values }, n) => ({
    id: `${collection}-${n + 1}`,
    ...{ collection, values, revision: 1 },
    ...{ createdAt: at, createdBy: you, updatedAt: at, updatedBy: you },
  }));

/** Ten weeks of training that ends today, two squats in. */
export function workoutRecords(now: number): AppRecord[] {
  const rows: { at: number; values: AppValues }[] = [];
  const train = (daysAgo: number, exercise: string, weight: number, reps: number[]) => {
    const start = now - daysAgo * DAY - 40 * 60_000;
    for (const each of reps)
      rows.push({
        at: start + rows.length * 1000,
        values: { exercise, weight, reps: each, date: dayOf(start) },
      });
  };
  // A lighter week now and then, as people train.
  const load = [0, 1, 2, 1, 3, 4, 3, 5, 6, 7];
  load.forEach((level, week) => {
    const ago = (load.length - 1 - week) * 7;
    train(ago + 4, "Squat", 82.5 + level * 2.5, [5, 5, week % 3 === 2 ? 6 : 5]);
    train(ago + 4, "Bench", 55 + level * 1.25, [6, 6, 5]);
    train(ago + 4, "Row", 50 + level * 1.25, [8, 8, 8]);
    train(ago + 2, "Deadlift", 105 + level * 2.5, [5, 5]);
    train(ago + 2, "Press", 35 + Math.floor(level / 2) * 1.25, [6, 5, 5]);
    if (ago === 0) train(0, "Squat", 102.5, [5, 4]);
    else {
      train(ago, "Squat", 85 + level * 2.5, [5, 5, 4 + (week % 2)]);
      train(ago, "Bench", 56.25 + level * 1.25, [5, 5, 5]);
    }
  });
  return recordsOf("sets", rows);
}

export const shoppingRecords = (now: number): AppRecord[] =>
  recordsOf(
    "items",
    (
      [
        ["Oat milk", false],
        ["Lemons", false],
        ["Chickpeas, two tins", false],
        ["Coffee beans", false],
        ["Bread", true],
        ["Spinach", true],
      ] as const
    ).map(([name, got], n) => ({ at: now - DAY + n * 1000, values: { name, got } })),
  );
