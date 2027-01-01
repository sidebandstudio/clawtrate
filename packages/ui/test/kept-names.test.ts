// Everything the interface keeps on this device, and whether the app's second copy has it (#6853).
// Whoever keeps something new adds it here, and so decides that: what a person typed and hasn't sent
// or saved belongs in the copy (`isCopiedDraft`), unless there is a reason why not. So do the themes
// a person made and the one in use (`isThemeEntry`, #6863).
import { isCopied } from "@clawtrate/core";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const src = new URL("../src/", import.meta.url);
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => {
    const text = readFileSync(new URL(name, src), "utf8");
    // The code alone: a comment may name anything.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return { file: name.replaceAll("\\", "/"), code };
  });

const WRITES =
  /(?<!function )(?:[\w$.?]+(?:\(\))?\??\.setItem|\bhost\.write|\bwritePreference|\bwriteIdSet|\bkeepWords|\bkeptAnswers|\bwriteDraft|\bwriteEntry|\busePageDraft|\bdeviceSwitch|\bindexedDB\.open)(?:<[^()]*>)?\(\s*[^,()]*(?:\([^()]*\))?/g;
/** Each call that keeps something, as its file, what it calls and the name it gives. */
const writes = sources.flatMap(({ file, code }) =>
  (code.match(WRITES) ?? []).map((call) => `${file} ${call.replace(/\(\s+/, "(").trim()}`),
);

const COPIED = [
  "apps/open-apps.ts storage().setItem(key",
  "apps/entry-copy.ts localStorage.setItem(name",
  "Composer.tsx localStorage.setItem(key",
  "bots/BotKnowledge.tsx usePageDraft(DRAFT",
  "bots/BotSkills.tsx usePageDraft(EDIT_DRAFT",
  "bots/BotSkills.tsx usePageDraft(SKILL_DRAFT",
  "bots/Instructions.tsx localStorage.setItem(STORED + key",
  "bots/bot-forms.ts keepWords(LEGACY(on)",
  "bots/bot-forms.ts keepWords(keyOf(on, draft.id)",
  "bots/bot-forms.ts keepWords(keyOf(on, form.id)",
  "bots/bot-forms.ts keepWords(keyOf(on, id)",
  "bots/forget-typed.ts writeDraft(key",
  "bots/page-drafts.ts writeDraft(key",
  "bots/starter-recovery.ts keepWords(prefix(on)",
  "bots/starter-recovery.ts keepWords(prefix(plan.reviewed.engine)",
  "apps/app-request.ts keepWords(keyOf(on)",
  'cards/LateQuestionCard.tsx keptAnswers<Answers>("late-question"',
  'cards/QuestionCard.tsx keptAnswers<Drafts>("question"',
  "cards/kept-answers.ts keepWords(at(key)",
  "draft-chips.ts localStorage.setItem(keptAt(key)",
  "routines/kept.ts writeDraft(at",
  "kept-drafts.ts writeDraft(name",
  "secret-draft.ts writeEntry(key",
  "Composer.tsx writeEntry(now",
  "Composer.tsx writeEntry(was",
  "Messages.tsx writeDraft(draftKey",
  "work/InteractivePage.tsx writeDraft(version",
  // These read which question a draft answers, by a name that two modules use.
  "Composer.tsx keptAnswers(home",
  "Composer.tsx keptAnswers(now",
  "Composer.tsx keptAnswers(was",
  "draft-answers.ts keptAnswers(key",
  "draft-why.ts storage().setItem(keptAt(key)",
  "editing.ts storage().setItem(NAME + home",
  "kept-drafts.ts storage().setItem(name",
  "kept-drafts.ts storage().setItem(now",
  "kept-drafts.ts storage().setItem(was",
  "kept-drafts.ts storage().setItem(ENTRY + key",
  "kept-drafts.ts storage().setItem(WORDS_ALONE + key",
  "kept-drafts.ts storage().setItem(arrivedMark(key)",
  'kept-drafts.ts storage().setItem(partAt("-app", key)',
  'kept-drafts.ts storage().setItem(partAt("-hand-to", key)',
  "kept-drafts.ts store.setItem(name",
  "kept-files.ts localStorage.setItem(name",
  "kept-sends.ts storage().setItem(name",
  "kept-sends.ts storage().setItem(writingAt(home)",
  "memory/EngineMemory.tsx usePageDraft(ABOUT_YOU_DRAFT",
  "memory/EngineMemory.tsx usePageDraft(MEMORY_DRAFT",
  "private-files.ts storage().setItem(name",
  "quotes.ts keepWords(key",
  "quotes.ts storage().setItem(keptAt(key)",
  "quotes.ts storage().setItem(name",
  "settings/AboutYouPage.tsx usePageDraft(ABOUT_YOU_DRAFT",
  "settings/SkillsPage.tsx usePageDraft(EDIT_DRAFT",
  "settings/SkillsPage.tsx usePageDraft(NEW_SKILL",
  "work/page-edits.ts keepWords(home + KEPT",
  // The themes and the choice of one, but not the size of the sidebar's pictures (`isThemeEntry`).
  "appearance/store.ts globalThis.localStorage?.setItem(`clawtrate.${key}`",
  "appearance/store.ts host.write(key",
];
/** Each by why it isn't in the copy. */
const LEFT_OUT = {
  "What was typed, for no engine: a theme's description. The copy has only what is one engine's.": [
    "appearance/designer/session.ts keepWords(TYPED",
  ],
  "What moves the copy, and all else kept, to a copied Mac's own engine, and that it did.": [
    "copied-words.ts kept.setItem(MOVED",
    "copied-words.ts kept.setItem(name",
    "copied-words.ts kept.setItem(now",
  ],
  "A draft an old version kept under an address: nobody can say whose it is. And what became of it.":
    [
      "legacy-drafts.ts storage.setItem(SINCE",
      "legacy-drafts.ts storage.setItem(`${DECIDED}${from}`",
      "legacy-drafts.ts storage.setItem(`${family}${to}`",
    ],
  "The copy's own: its id, and what it gives back.": [
    "draft-copy.ts localStorage.setItem(ID",
    "draft-copy.ts localStorage.setItem(name",
  ],
  "A setting or how something is arranged: chosen, not typed.": [
    "appearance/designer/choices.ts writePreference(PREFERENCE",
    "appearance/designer/image-plan.ts writePreference(GENERATED",
    "appearance/designer/image-plan.ts writePreference(KEY",
    "appearance/theme-panel-place.ts writePreference(KEY",
    "app-settings.ts deviceSwitch(useShowCommands",
    "app-settings.ts deviceSwitch(useShowThinking",
    "import/left-out.ts writePreference(key(computer)",
    "panel-width.ts writePreference(KEY",
    "panel-width.ts writePreference(READING_KEY",
    'preferences.ts deviceSwitch("commands"',
    'preferences.ts deviceSwitch("thinking"',
    "preferences.ts globalThis.localStorage?.setItem(`clawtrate.${key}`",
    "preferences.ts writePreference(key",
    "rail-width.ts writePreference(KEY",
    "rail-width.ts writePreference(UNFOLDED_KEY",
    "roster.ts writePreference(SORT_KEY",
    "roster.ts writePreference(from",
    "roster.ts writePreference(rosterKey(now.scope)",
    "roster.ts writePreference(rosterKey(scope)",
    'voice-settings.ts writePreference("voice"',
    'voice-settings.ts writePreference("voicePace"',
    "work/FilesTab.tsx writePreference(`workspaceSort.${botId}`",
    "work/library-pins.ts writePreference(from",
    "work/library-pins.ts writePreference(key",
    "work/live-computer.ts writePreference(key",
    "work/reader-find.ts writePreference(wrapKey(lines)",
  ],
  "What was open, seen or asked: the place in the app, and no words.": [
    "App.tsx writePreference(key",
    "CopiedCard.tsx storage().setItem(CLOSED",
    'Shell.tsx writePreference("panel"',
    'Shell.tsx writePreference("workTab"',
    'apps/nav.ts writePreference("app"',
    "bots/setup-offers.ts writePreference(key(scope)",
    "routines/calendar.ts writePreference(DISMISSED",
    "selection.ts writeIdSet(`unfolded:${key}`",
    "selection.ts writeIdSet(`unfolded:${scope}`",
    'selection.ts writePreference("firstHome"',
    "selection.ts writePreference(botKey",
    "selection.ts writePreference(foldedKey",
    "selection.ts writePreference(seenKey",
    "selection.ts writePreference(tasksKey",
  ],
  "Not in the storage the copy is of, or made again at no cost.": [
    "appearance/adjust.ts localStorage.setItem(key",
    "appearance/scene-cache.ts globalThis.localStorage?.setItem(CACHE",
    'appearance/wallpaper-storage.ts indexedDB.open("clawtrate.studio.pictures"',
    "work/page-values.ts sessionStorage.setItem(STORED",
  ],
};

it("#6853: all that is kept on this device is named here, as in the copy or with why it isn't", () => {
  const known = [...COPIED, ...Object.values(LEFT_OUT).flat()];
  expect(new Set(known).size).toBe(known.length);
  expect([...new Set(writes)].toSorted()).toEqual(known.toSorted());
});

/** Names in the browser's storage as the app writes them, each kind once. */
const NAMES = {
  copied: [
    ...["", "-app", "-arrived", "-chips", "-editing", "-engine-files", "-entry", "-file-order"],
    ...[
      "-files",
      "-hand-to",
      "-held-files",
      "-private-files",
      "-quotes",
      "-tasks",
      "-unread-files",
      "-why",
      "-writing",
    ],
  ].map((part) => `clawtrate.draft${part}.engine:e1|t1`),
  "copied, of its own shape": [
    "clawtrate.draft-sending.engine:e1|t1|s1",
    'clawtrate.draft.["engine:e1","wren","t1","m1"]',
    "clawtrate.draft.engine:e1|knowledge:wren",
    'clawtrate.draft.engine:e1|routine-form|["e1","wren","routine","r1"]',
    "clawtrate.draft.kept/engine:e1|new-app",
    "clawtrate.draft.kept/engine:e1|new-bot|f1",
    "clawtrate.draft.kept/engine:e1|starter-bots|c1",
    "clawtrate.draft.kept/engine:e1|t1|page-edits",
    'clawtrate.draft.kept/engine:e1|t1|quote-comment|["s1","m1",0,4,false]',
    "clawtrate.instructions-draft.e1\nwren",
    "clawtrate.app-writes.e1.gym:w1",
  ],
  "copied, of the themes": [
    ...["appearance-stamp", "bubbles", "extended", "paint", "saved-themes", "theme"],
    ...["theme-settings", "themes"],
  ].map((key) => `clawtrate.${key}`),
  "left out": [
    "clawtrate.app-writes..gym:w1",
    "clawtrate.app-writes.ws://sample.invalid.gym:w1",
    "clawtrate.app-writes.e1.:w1",
    "clawtrate.app-writes.e1.gym:",
    "clawtrate.copied-phones-closed",
    "clawtrate.copied-words",
    "clawtrate.draft-copy-id",
    "clawtrate.draft-decided.ws://sample.invalid/ws|t1",
    // Two drafts as they were while they join: a start puts them back before it reads the copy.
    "clawtrate.draft-joining.engine:e1|t1",
    "clawtrate.draft.ws://sample.invalid/ws|t1",
    "clawtrate.draft.kept/theme-question",
    "clawtrate.drafts-per-engine-since",
    // A copied Mac moves these preferences, but the backup of unsent words excludes them.
    "clawtrate.app",
    "clawtrate.firstHome",
    "clawtrate.hiddenMac",
    'clawtrate.hiddenMac.["e1","t1"]',
    "clawtrate.libraryPins:gateway:e1:wren",
    "clawtrate.list.home1",
    "clawtrate.sidebarPictures",
    "clawtrate.voice",
  ],
};

it("#6853: each name written out in the code is one of those, and the copy goes by them", () => {
  const all = Object.values(NAMES).flat();
  expect(all.filter(isCopied)).toEqual([
    ...NAMES.copied,
    ...NAMES["copied, of its own shape"],
    ...NAMES["copied, of the themes"],
  ]);
  /** Names of locks, of another storage, or of a setting (`writePreference`): each is listed above. */
  const OTHERS = [
    ...["clawtrate.", "clawtrate.adjust-probe", "clawtrate.creating.", "clawtrate.page-values"],
    ...["clawtrate.scene-contrast", "clawtrate.sending.", "clawtrate.studio.pictures"],
  ];
  const starts = sources.flatMap(({ code }) =>
    [...code.matchAll(/["'`](clawtrate\.[^"'`]*)/g)].map(([, name]) =>
      name!.replace(/\$\{[\s\S]*/, ""),
    ),
  );
  const parts = [
    ...sources.find(({ file }) => file === "kept-drafts.ts")!.code.matchAll(/"(-[a-z-]+)"/g),
  ];
  const written = [...starts, ...parts.map(([, part]) => `clawtrate.draft${part}.`)];
  expect(parts.length).toBeGreaterThan(5);
  const unknown = written.filter(
    (start) => !OTHERS.includes(start) && !all.some((name) => name.startsWith(start)),
  );
  expect([...new Set(unknown)]).toEqual([]);
});
