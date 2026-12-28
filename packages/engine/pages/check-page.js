// What an app's `check` has to work with: the page as the person uses it, by the words they read.
/* oxlint-disable no-unused-vars -- the bot's own check, put after this, calls them. */
const compact = (text) => String(text).replace(/\s+/g, "").toLowerCase();
const calledOf = (el) => {
  const label = el.closest("label") ?? (el.id && document.querySelector(`label[for="${el.id}"]`));
  const own = el.matches("input[type=button]")
    ? el.value
    : /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)
      ? ""
      : el.textContent;
  return el.getAttribute("aria-label") ?? (own || label?.textContent || "");
};
const after = () => new Promise((resolve) => setTimeout(resolve, 60));
const called = async (name, selector) => {
  const wanted = compact(name);
  let all;
  for (let tries = 0; ; tries += 1) {
    all = Array.from(document.querySelectorAll(selector));
    const found =
      all.find((el) => compact(calledOf(el)) === wanted) ??
      all.find((el) => compact(calledOf(el)).includes(wanted));
    if (found && !found.matches(":disabled")) return found;
    if (tries === 15) {
      if (found) throw new Error(`check: "${name}" stayed disabled.`);
      break;
    }
    await after();
  }
  const there = all
    .map(calledOf)
    .filter(Boolean)
    .slice(0, 20)
    .join(", ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  throw new Error(`check: nothing is called "${name}". There is: ${there || "nothing"}.`);
};
const press = async (name) => {
  const el = await called(
    name,
    "button,input[type=button],summary,[role=button],[role=tab],[role=switch],input[type=checkbox],input[type=radio]",
  );
  // The worker's click doesn't toggle an input as the browser does before sending the event.
  const toggle = el.matches("input[type=checkbox],input[type=radio]");
  if (toggle) {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "checked").set;
    if (el.type === "radio" && el.name)
      for (const other of document.querySelectorAll("input[type=radio]"))
        if (other !== el && other.name === el.name && other.closest("form") === el.closest("form"))
          set.call(other, false);
    set.call(el, el.type === "radio" || !el.checked);
  }
  el.click();
  if (toggle)
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  await after();
};
const fill = async (name, value) => {
  const el = await called(name, "input,select,textarea");
  if (el.hasAttribute("readonly")) throw new Error(`check: "${name}" is read-only.`);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, String(value));
  for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  await after();
};
const wrote = () => console.log("app-check-wrote");
// Only the display knows what the browser drew after applying the page's styles.
const shows = (text) =>
  new Promise((resolve) => {
    const read = ({ data }) => {
      if (typeof data.checkText !== "string") return;
      globalThis.removeEventListener("message", read);
      resolve(compact(data.checkText).includes(compact(text)));
    };
    globalThis.addEventListener("message", read);
    globalThis.postMessage({ checkText: true });
  });
const see = async (text) => {
  for (let tries = 0; !(await shows(text)); tries += 1) {
    if (tries === 15) throw new Error(`check: "${text}" isn't on the page.`);
    await after();
  }
};
const gone = async (text) => {
  for (let tries = 0; await shows(text); tries += 1) {
    if (tries === 15) throw new Error(`check: "${text}" is still on the page.`);
    await after();
  }
};

while (globalThis.pageApp.view().loading) await after();
