// The docs page's script: the rail that follows the reading, the chapters' sheet on a narrow
// window, Search, old links and Copy. ../theme.js is the theme switch and ../claws.js the Claws.
// The page reads fully without any of them: every chapter open in the rail, and no Search.

(function () {
  const root = document.documentElement;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Copy a command. The label says what happened, then goes back.
  document.querySelectorAll("[data-copy]").forEach((button) => {
    const label = button.textContent;
    let reset = 0;
    button.addEventListener("click", async () => {
      const code = button.parentElement.querySelector("code");
      let said = "Copied";
      try {
        await navigator.clipboard.writeText(code.textContent);
      } catch {
        window.getSelection().selectAllChildren(code);
        said = "Selected";
      }
      clearTimeout(reset);
      button.textContent = said;
      reset = setTimeout(() => (button.textContent = label), 1800);
    });
  });

  // Places this page used to have, each with the one that says it today. An old link whose place
  // isn't here either opens the page at its top.
  const MOVED = {
    "getting-started": "local-engine",
    "what-you-need": "start-local",
    "first-launch": "start-local",
    "update-clawtrate": "update-mac",
    "remove-clawtrate": "where-your-data-goes",
    "connecting-to-openclaw": "import-bots",
    "set-up-openclaw-here": "import-bots",
    "openclaw-on-this-mac": "import-bots",
    "another-computer": "other-machines",
    "setup-codes": "iphone-beta",
    "permissions-and-approval": "daily-work",
    "name-or-leave-a-gateway": "other-machines",
    "provider-accounts": "start-local",
    "how-sign-ins-work": "how-credentials-are-stored",
    "sign-in-with-a-subscription": "start-local",
    "add-an-api-key": "start-local",
    "manage-or-disconnect-accounts": "where-settings-live",
    bots: "make-a-bot",
    "your-first-bot": "make-a-bot",
    "create-and-dress-a-bot": "make-a-bot",
    "organize-your-sidebar": "navigation-and-viewer-keys",
    "instructions-and-model": "make-a-bot",
    "where-a-bot-runs-commands": "other-machines",
    "duplicate-export-and-delete": "import-bot-file",
    "tasks-and-conversations": "daily-work",
    "the-main-window": "daily-work",
    "start-and-manage-tasks": "daily-work",
    "send-steer-queue-and-stop": "daily-work",
    "action-cards-and-activity": "daily-work",
    "approvals-and-questions": "daily-work",
    "bot-to-bot-cards": "daily-work",
    "bot-to-bot-and-t3-code-cards": "daily-work",
    "the-work-pane": "daily-work",
    "open-and-resize-work": "daily-work",
    "files-and-the-file-reader": "daily-work",
    "routines-and-check-ins": "daily-work",
    "view-routines-on-a-calendar": "daily-work",
    "create-and-edit-routines": "daily-work",
    "pause-run-and-check-history": "daily-work",
    "set-up-check-ins": "daily-work",
    "usage-and-budgets": "where-settings-live",
    "view-usage-by-bot": "where-settings-live",
    "set-warning-budgets": "where-settings-live",
    "breakdowns-and-task-context": "where-settings-live",
    "search-across-your-gateway": "search",
    "openclaw-models-and-settings": "where-settings-live",
    "conversation-and-quiet-hours": "notifications",
    "advanced-display-switches": "where-settings-live",
  };
  // A smaller heading's id began with its section's, so the longest part that is known decides.
  function moved(id) {
    for (let part = id; part; part = part.slice(0, Math.max(0, part.lastIndexOf("-")))) {
      if (Object.hasOwn(MOVED, part)) return MOVED[part];
      if (document.getElementById(part)?.matches(".chapter, .sec")) return part;
    }
    return null;
  }
  function redirect() {
    const id = location.hash.slice(1);
    const to = id && !document.getElementById(id) && moved(id);
    if (to) location.replace(`#${to}`);
  }

  // The rail follows the reading: the chapter on screen opens to its sections, and the section
  // being read is marked. On a narrow window the strip under the bar names the same place.
  const rail = document.getElementById("rail");
  const here = document.querySelector("[data-here]");
  const places = [...document.querySelectorAll(".chapter-head, .sec")].map((el) => {
    const chapter = el.closest(".chapter");
    const section = el.classList.contains("sec") ? el : null;
    return {
      el,
      id: (section || chapter).id,
      bot: rail.querySelector(`[data-chapter="${chapter.id}"]`),
      chapter: chapter.querySelector("h2").firstChild.textContent.trim(),
      section: section ? section.querySelector("h3").firstChild.textContent.trim() : "",
    };
  });
  let entries = null;
  let at;
  // The place a link asked for. Near the end of the page a heading cannot reach the line the
  // reading is judged by, so a link's place stays the current one while it is on screen, until
  // the reader scrolls by hand.
  let asked = null;
  function follow() {
    const line = window.innerHeight * 0.3;
    let now = places[0];
    for (const place of places) {
      if (place.el.getBoundingClientRect().top > line) break;
      now = place;
    }
    if (asked) {
      const box = asked.el.getBoundingClientRect();
      if (box.top >= window.innerHeight || box.bottom <= 0) asked = null;
      else if (places.indexOf(asked) > places.indexOf(now)) now = asked;
    } else if (window.scrollY + window.innerHeight >= root.scrollHeight - 2) {
      // At the very end, the last place is the one being read.
      now = places[places.length - 1];
    }
    if (now === at) return;
    at = now;
    rail.querySelectorAll(".rail-bot").forEach((bot) => {
      bot.toggleAttribute("data-on", bot === now.bot);
      bot.querySelector(".rail-fold").inert = bot !== now.bot;
    });
    rail.querySelectorAll("[aria-current]").forEach((a) => a.removeAttribute("aria-current"));
    if (here) here.innerHTML = now.chapter + (now.section ? ` <span>· ${now.section}</span>` : "");
    const link = rail.querySelector(`.rail-tasks a[href="#${now.id}"]`);
    if (link) link.setAttribute("aria-current", "location");
    // Keep the open chapter in view inside the rail, without moving the page.
    const top = now.bot.offsetTop;
    if (top < rail.scrollTop + 60 || top > rail.scrollTop + rail.clientHeight - 200)
      rail.scrollTo({ top: top - 80, behavior: still.matches ? "auto" : "smooth" });
  }
  let queued = false;
  const onScroll = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      follow();
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  for (const byHand of ["wheel", "touchmove", "keydown"])
    window.addEventListener(byHand, () => (asked = null), { passive: true });
  follow();

  // The chapters' sheet on a narrow window.
  const opener = document.querySelector("[data-rail-open]");
  const stage = document.getElementById("main");
  function sheet(open) {
    if (open) root.dataset.rail = "";
    else delete root.dataset.rail;
    // While the sheet covers the page, the page under it takes no focus.
    stage.inert = open;
    opener.setAttribute("aria-expanded", String(open));
    if (open)
      (rail.querySelector("[data-on] .rail-row") || rail.querySelector(".rail-row")).focus();
  }
  if (opener) {
    opener.addEventListener("click", () => sheet(!("rail" in root.dataset)));
    rail.addEventListener("click", (event) => {
      if (event.target.closest("a")) sheet(false);
    });
    window.matchMedia("(min-width: 1101px)").addEventListener("change", () => sheet(false));
  }

  // The heading a link led to is marked for a moment, once the page has scrolled it into view.
  let arriving = null;
  function arrive() {
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (!target) return;
    // A chapter's link names the chapter itself, whose first place is its heading.
    asked = places.find((place) => place.el.contains(target) || target.contains(place.el)) || null;
    onScroll();
    const heading = target.matches("h4") ? target : target.querySelector("h2, h3");
    if (!heading) return;
    const mark = () => {
      heading.classList.remove("arrived");
      void heading.offsetWidth;
      heading.classList.add("arrived");
    };
    if (arriving) arriving.disconnect();
    if (!("IntersectionObserver" in window)) return mark();
    arriving = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        arriving.disconnect();
        mark();
      },
      // In view means clear of the bar, which covers the top of the window.
      {
        threshold: 1,
        rootMargin: `-${parseFloat(getComputedStyle(root).getPropertyValue("--bar-h")) || 0}px 0px 0px`,
      },
    );
    arriving.observe(heading);
  }
  window.addEventListener("hashchange", arrive);
  window.addEventListener("hashchange", redirect);
  arrive();
  redirect();

  // Pictures rise once as they come into view.
  const figures = [...document.querySelectorAll(".fig")];
  if ("IntersectionObserver" in window) {
    const watcher = new IntersectionObserver(
      (entries) =>
        entries
          .filter((entry) => entry.isIntersecting)
          .forEach((entry) => {
            entry.target.classList.add("in");
            watcher.unobserve(entry.target);
          }),
      { rootMargin: "0px 0px -6% 0px" },
    );
    figures.forEach((figure) => watcher.observe(figure));
  } else figures.forEach((figure) => figure.classList.add("in"));

  // A picture opens larger, in the theme the page is in. A press anywhere but the close button
  // closes it, as Esc does.
  const view = document.querySelector("[data-view]");
  const room = view.querySelector("[data-view-room]");
  document.querySelectorAll(".fig-stage").forEach((stage) => {
    const show = () => {
      const shot = [...stage.querySelectorAll(".shot")].find((img) => img.offsetParent);
      const large = new Image();
      large.src = shot.currentSrc || shot.src;
      large.alt = shot.alt;
      // The file is twice its width attribute; a picture not loaded yet has no size of its own,
      // and its width on screen may be less than the attribute says.
      large.style.setProperty(
        "--natural",
        `${shot.naturalWidth || Number(shot.getAttribute("width")) * 2}px`,
      );
      room.replaceChildren(large);
      view.showModal();
    };
    stage.querySelector(".fig-open").addEventListener("click", show);
    stage.querySelectorAll(".shot").forEach((shot) => shot.addEventListener("click", show));
  });
  room.addEventListener("click", () => view.close());
  view.querySelector("[data-view-close]").addEventListener("click", () => view.close());

  // Search: every chapter, section and smaller heading on the page, by its name and its words.
  const find = document.querySelector("[data-find]");
  const field = find.querySelector("input");
  const list = find.querySelector("[data-find-list]");
  const none = find.querySelector("[data-find-none]");
  const status = find.querySelector("[data-find-status]");
  const noneWords = none.textContent;
  let shown = [];
  let chosen = 0;

  document.querySelectorAll("[data-keys]").forEach((keys) => {
    if (!mac) keys.innerHTML = "<kbd>Ctrl</kbd><kbd>K</kbd>";
  });

  // A table's rows read as sentences, so a result's excerpt does not run its cells together.
  const words = (el) =>
    (el.matches(".table")
      ? [...el.querySelectorAll("tbody tr")]
          .map((row) => [...row.cells].map((cell) => cell.textContent.trim()).join(": "))
          .map((row) => row.replace(/[.:]?$/, "."))
          .join(" ")
      : el.matches(".fig")
        ? (el.querySelector("figcaption") || el).textContent
        : el.textContent
    )
      .replace(/\s+/g, " ")
      .trim();
  function index() {
    entries = [];
    document.querySelectorAll(".chapter").forEach((chapter) => {
      const name = chapter.querySelector("h2").firstChild.textContent.trim();
      entries.push({
        id: chapter.id,
        name,
        where: "",
        text: words(chapter.querySelector(".chapter-say")),
        chapter: true,
      });
      chapter.querySelectorAll(".sec").forEach((section) => {
        const title = section.querySelector("h3").firstChild.textContent.trim();
        // A section's words run up to its first smaller heading; each of those is its own entry.
        let text = "";
        let part = null;
        [...section.children].slice(1).forEach((child) => {
          if (child.tagName === "H4") {
            part = {
              id: child.id || section.id,
              name: words(child),
              where: `${name} · ${title}`,
              text: "",
            };
            entries.push(part);
          } else if (part) part.text += " " + words(child);
          else text += " " + words(child);
        });
        entries.push({ id: section.id, name: title, where: name, text: text.trim() });
      });
    });
    entries.forEach((entry) => {
      entry.lowName = entry.name.toLowerCase();
      entry.lowText = entry.text.toLowerCase();
    });
  }

  const esc = (text) =>
    text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  function marked(text, terms) {
    const pattern = new RegExp(
      `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
      "gi",
    );
    // Split the words themselves, so a term never matches inside an escaped character.
    return text
      .split(pattern)
      .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
      .join("");
  }
  function excerpt(entry, terms) {
    const hit = Math.min(
      ...terms.map((t) => entry.lowText.indexOf(t)).filter((position) => position >= 0),
    );
    if (!Number.isFinite(hit)) return entry.text.slice(0, 150);
    const from = Math.max(0, entry.text.lastIndexOf(" ", Math.max(0, hit - 50)));
    return (from ? "…" : "") + entry.text.slice(from, from + 170).trim();
  }

  function search() {
    const terms = field.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) shown = entries.filter((entry) => entry.chapter);
    else
      shown = entries
        .map((entry) => {
          let score = 0;
          for (const term of terms) {
            const inName = entry.lowName.indexOf(term);
            const inText = entry.lowText.indexOf(term);
            if (inName < 0 && inText < 0) return null;
            if (inName === 0) score += 14;
            else if (inName > 0) score += entry.lowName[inName - 1] === " " ? 10 : 6;
            if (inText >= 0) score += inText === 0 || entry.lowText[inText - 1] === " " ? 2 : 1;
          }
          return { entry, score: score + (entry.chapter ? 1 : 0) };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map((result) => result.entry);
    chosen = 0;
    list.innerHTML = shown
      .map((entry, i) => {
        const name = terms.length ? marked(entry.name, terms) : esc(entry.name);
        const where = entry.where ? `<span class="find-in">${esc(entry.where)}</span>` : "";
        const text = terms.length ? marked(excerpt(entry, terms), terms) : esc(entry.text);
        return `<li role="option" id="find-${i}" data-id="${entry.id}" aria-selected="${i === 0}"><span class="find-name">${name}${where}</span><span class="find-words">${text}</span></li>`;
      })
      .join("");
    list.hidden = !shown.length;
    none.hidden = !!shown.length;
    field.setAttribute("aria-expanded", String(!!shown.length));
    if (!shown.length) none.textContent = noneWords.replace("{query}", field.value.trim());
    status.textContent = terms.length ? `${shown.length} found` : "";
    field.setAttribute("aria-activedescendant", shown.length ? "find-0" : "");
  }
  function move(to) {
    if (!shown.length) return;
    chosen = (to + shown.length) % shown.length;
    [...list.children].forEach((item, i) =>
      item.setAttribute("aria-selected", String(i === chosen)),
    );
    list.children[chosen].scrollIntoView({ block: "nearest" });
    field.setAttribute("aria-activedescendant", `find-${chosen}`);
  }
  function go(id) {
    find.close();
    const target = document.getElementById(id);
    if (location.hash === `#${id}`) {
      target.scrollIntoView();
      arrive();
    } else location.hash = id;
    // Reading goes on from the result: its heading takes focus, without a second scroll.
    const heading = target.matches("h4") ? target : target.querySelector("h2, h3");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  function openFind() {
    if (find.open) return;
    if (!entries) index();
    sheet(false);
    field.value = "";
    search();
    find.showModal();
    field.focus();
  }
  document
    .querySelectorAll("[data-find-open]")
    .forEach((button) => button.addEventListener("click", openFind));
  field.addEventListener("input", search);
  field.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") move(chosen + 1);
    else if (event.key === "ArrowUp") move(chosen - 1);
    else if (event.key === "Enter" && shown[chosen]) go(shown[chosen].id);
    else return;
    event.preventDefault();
  });
  list.addEventListener("click", (event) => {
    const item = event.target.closest("li");
    if (item) go(item.dataset.id);
  });
  list.addEventListener("pointermove", (event) => {
    const item = event.target.closest("li");
    if (item && item.getAttribute("aria-selected") !== "true")
      move([...list.children].indexOf(item));
  });
  // A press on the scrim, outside the palette, closes it.
  find.addEventListener("click", (event) => {
    if (event.target === find) find.close();
  });
  find.querySelector("[data-find-close]").addEventListener("click", () => find.close());

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openFind();
    } else if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      openFind();
    } else if (event.key === "Escape" && "rail" in root.dataset) {
      sheet(false);
      opener.focus();
    }
  });
})();
