// What an app's `check` has to work with: the page as the person uses it, by the words they read.
/* oxlint-disable no-unused-vars -- the bot's own check, put after this, calls them. */
const compact = (text) => String(text).replace(/\s+/g, "").toLowerCase();
const calledOf = (el) => {
  const label = el.closest("label") ?? (el.id && document.querySelector(`label[for="${el.id}"]`));
  const own = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ? "" : el.textContent;
  return el.getAttribute("aria-label") ?? (own || label?.textContent || "");
};
const called = (name, selector) => {
  const all = Array.from(document.querySelectorAll(selector));
  const wanted = compact(name);
  const found =
    all.find((el) => compact(calledOf(el)) === wanted) ??
    all.find((el) => compact(calledOf(el)).includes(wanted));
  if (found) return found;
  const there = all
    .map(calledOf)
    .filter(Boolean)
    .slice(0, 20)
    .join(", ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  throw new Error(`check: nothing is called "${name}". There is: ${there || "nothing"}.`);
};
const after = () => new Promise((resolve) => setTimeout(resolve, 60));
const press = async (name) => {
  const el = called(
    name,
    "button,summary,[role=button],[role=tab],[role=switch],input[type=checkbox],input[type=radio]",
  );
  if (el.hasAttribute("disabled")) throw new Error(`check: "${name}" is disabled.`);
  // The worker's click doesn't toggle an input as the browser does before sending the event.
  const toggle = el.matches("input[type=checkbox],input[type=radio]");
  if (toggle)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "checked").set.call(
      el,
      el.type === "radio" || !el.checked,
    );
  el.click();
  if (toggle)
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  await after();
};
const fill = async (name, value) => {
  const el = called(name, "input,select,textarea");
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, String(value));
  for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  await after();
};
const wrote = () => console.log("app-check-wrote");
const shows = (text) => {
  const body = document.body.cloneNode(true);
  for (const el of body.querySelectorAll("input,textarea,select,script,style")) el.remove();
  return compact(body.textContent).includes(compact(text));
};
const see = async (text) => {
  for (let tries = 0; !shows(text); tries += 1) {
    if (tries === 15) throw new Error(`check: "${text}" isn't on the page.`);
    await after();
  }
};
const gone = async (text) => {
  for (let tries = 0; shows(text); tries += 1) {
    if (tries === 15) throw new Error(`check: "${text}" is still on the page.`);
    await after();
  }
};
