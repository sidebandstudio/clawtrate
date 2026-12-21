// A budget a bot made as an interactive page, with one switch the person sets: the garden club's
// funds, what it has spent and a deposit it is owed, and what is left with the deposit or without.
// The same page as plain HTML and as React, each keeping the switch in localStorage and working
// the totals out from it. Revised, it is retitled and counts seedlings as an extra cost. Everything
// here is made up. Shared by the fixture's page scenes and the engine's page specs.

/** What is left, and the line that says so, with the deposit counted (`on`) or not. */
export const BUDGET = {
  title: "Garden club budget",
  toggle: "Include the $40 deposit",
  left: { off: "$60", on: "$100" },
  summary: {
    off: "Before the $40 deposit comes back, $60 is left to spend.",
    on: "With the $40 deposit back, $100 is left to spend.",
  },
} as const;

/** The budget once revised: a new title, and seedlings as a figure of their own. */
export const REVISED_BUDGET = {
  title: "Can we buy seedlings?",
  toggle: BUDGET.toggle,
  left: { off: "$35", on: "$75" },
  summary: {
    off: "Before the $40 deposit comes back, buying $25 of seedlings leaves $35.",
    on: "With the $40 deposit back, $75 is left after the seedlings.",
  },
} as const;

const STYLE = `
  main{font:15px/1.5 'Avenir Next','Gill Sans',system-ui,sans-serif;background:#14241c;color:#eef3ea;padding:26px 28px;border-radius:16px}
  .kicker{margin:0;font:600 12px/1.2 ui-monospace,monospace;letter-spacing:1.4px;text-transform:uppercase;color:#a8c4b0}
  h1{font:600 30px/1.15 Georgia,'Iowan Old Style',serif;margin:6px 0 6px;letter-spacing:-.01em}
  #summary{margin:0;color:#cfdccf}
  .figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:18px;margin:22px 0 18px}
  figure{margin:0}
  figure b{display:block;font:500 30px/1.1 'Avenir Next',system-ui,sans-serif;font-variant-numeric:tabular-nums}
  figcaption{font-size:14px}
  figure small{display:block;font-size:13px;color:#93a99a}
  figure small.good{color:#7fdcab}
  .toggle{display:flex;gap:10px;align-items:center;cursor:pointer}
  .switch{appearance:none;margin:0;width:38px;height:22px;border-radius:11px;background:#43554a;position:relative;cursor:pointer;transition:background .15s}
  .switch::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
  .switch:checked{background:#5fc993}
  .switch:checked::after{transform:translateX(16px)}
  .switch:focus-visible{outline:2px solid #cfe9d8;outline-offset:2px}
  ul{list-style:none;margin:18px 0 0;padding:0;border-top:1px solid #2c4135}
  li{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px solid #2c4135}
  li small{display:block;font-size:13px;color:#93a99a}
  li b{font-weight:500;font-variant-numeric:tabular-nums;color:#c7d5ca}
  em{font-style:normal;color:#93a99a}
  em.good{color:#7fdcab}
  @media(max-width:480px){main{padding:20px}h1{font-size:25px}figure b{font-size:25px}}
`;

/** The page's markup, in HTML or in JSX (`className`), for the budget or its revision. */
function markup(
  jsx: boolean,
  revised: boolean,
  live: {
    on: string;
    left: string;
    summary: string;
    note: string;
    state: string;
    stateClass: string;
    noteClass: string;
  },
) {
  const cls = jsx ? "className" : "class";
  const words = revised ? REVISED_BUDGET : BUDGET;
  return `<main>
  <p ${cls}="kicker">Spring planting</p>
  <h1 id="title">${words.title}</h1>
  <p id="summary">${live.summary}</p>
  <div ${cls}="figures">
    <figure><b id="left">${live.left}</b><figcaption>${revised ? "Left after seedlings" : "Left to spend"}</figcaption><small id="left-note" ${cls}=${live.noteClass}>${live.note}</small></figure>
    <figure><b>$250</b><figcaption>Club funds</figcaption></figure>
    <figure><b>$190</b><figcaption>Spent</figcaption><small>Tools and soil</small></figure>${
      revised
        ? `
    <figure><b>$25</b><figcaption>Seedlings</figcaption><small>Extra cost</small></figure>`
        : ""
    }
  </div>
  <label ${cls}="toggle"><input type="checkbox" role="switch" ${cls}="switch" id="deposit"${live.on}/> ${BUDGET.toggle}</label>
  <ul>
    <li><span>Club funds</span><b>$250</b></li>
    <li><span>Spent<small>Tools and soil</small></span><b>−$190</b></li>${
      revised
        ? `
    <li><span>Seedlings<small>Extra cost</small></span><b>−$25</b></li>`
        : ""
    }
    <li><span>Hall deposit · <em id="deposit-state" ${cls}=${live.stateClass}>${live.state}</em><small>Owed back by the hall</small></span><b>+$40</b></li>
  </ul>
</main>`;
}

const leftOf = (revised: boolean) => (revised ? "250 - 190 - 25" : "250 - 190");
const summaryOf = (revised: boolean, left: string, on: string) => {
  const words = revised ? REVISED_BUDGET : BUDGET;
  // The summary with the amount left put in where the made-up words have it.
  const [offBefore, offAfter] = words.summary.off.split(words.left.off);
  const [onBefore, onAfter] = words.summary.on.split(words.left.on);
  return `(${on} ? ${JSON.stringify(onBefore)} + "$" + ${left} + ${JSON.stringify(onAfter)} : ${JSON.stringify(offBefore)} + "$" + ${left} + ${JSON.stringify(offAfter)})`;
};

/** The budget as plain HTML: the switch kept in localStorage, everything else worked out from it. */
export function budgetHtml(revised = false): string {
  return `<style>${STYLE}</style>${markup(false, revised, {
    on: "",
    left: "",
    summary: "",
    note: "",
    state: "",
    stateClass: '""',
    noteClass: '""',
  })}
<script>
  const deposit = document.getElementById("deposit");
  deposit.checked = localStorage.getItem("deposit") === "on";
  function draw() {
    const on = deposit.checked;
    const left = ${leftOf(revised)} + (on ? 40 : 0);
    document.getElementById("left").textContent = "$" + left;
    document.getElementById("summary").textContent = ${summaryOf(revised, "left", "on")};
    const note = document.getElementById("left-note");
    note.textContent = on ? "Includes the $40 deposit" : "Before the $40 deposit";
    note.className = on ? "good" : "";
    const state = document.getElementById("deposit-state");
    state.textContent = on ? "Included" : "Pending";
    state.className = on ? "good" : "";
  }
  deposit.addEventListener("change", () => {
    localStorage.setItem("deposit", deposit.checked ? "on" : "off");
    draw();
  });
  draw();
</script>`;
}

/** The same budget in React: the switch a controlled input whose first value is the kept one. */
export function budgetJsx(revised = false): string {
  return `import { useEffect, useState } from "react";
export default function Budget() {
  const [on, setOn] = useState(() => localStorage.getItem("deposit") === "on");
  useEffect(() => localStorage.setItem("deposit", on ? "on" : "off"), [on]);
  const left = ${leftOf(revised)} + (on ? 40 : 0);
  return <>
    <style>{${JSON.stringify(STYLE)}}</style>
    ${markup(true, revised, {
      on: " checked={on} onChange={(event) => setOn(event.target.checked)}",
      left: '{"$" + left}',
      summary: `{${summaryOf(revised, "left", "on")}}`,
      note: '{on ? "Includes the $40 deposit" : "Before the $40 deposit"}',
      state: '{on ? "Included" : "Pending"}',
      stateClass: '{on ? "good" : ""}',
      noteClass: '{on ? "good" : ""}',
    })}
  </>;
}`;
}
