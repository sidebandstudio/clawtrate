// A bot's change to what this page keeps on the device: the appearance, Show commands and Show
// thinking (#3873). The host asks only for one the person asked their bot for from here. Each is the
// write its own control makes, so everything on screen follows at once.
import {
  changeAppSetting,
  PAGE_SETTINGS,
  type AppSettingAnswer,
  type AppSettingAsk,
  type AppSettingValue,
  type ClawtrateBridge,
  type PageSetting,
} from "@clawtrate/core";
import { appearanceStore, type ModeChoice } from "./appearance/store.ts";
import { applyTheme } from "./appearance/theme-choice.ts";
import { themePanel } from "./appearance/theme-panel.ts";
import {
  BUBBLE_CHOICES,
  useShowCommands,
  useShowThinking,
  type BubbleChoice,
} from "./preferences.ts";

type Setting = {
  now(): AppSettingValue;
  /** The value a bot's own words name, as `set` takes it; undefined for one there isn't. */
  find(given: string): string | undefined;
  /** Whether a value kept for an Undo still stands for something here. */
  holds(value: string): boolean;
  /** False where this device didn't keep it: it is then as it was. */
  set(value: string, bridge: ClawtrateBridge): boolean;
  /** The names it has, where they are the person's own. */
  choices?(): string[];
  busy?(): boolean;
};

const store = appearanceStore;

/** One of a control's fixed choices, `[value, name]` each. */
function choice<T extends string>(
  choices: readonly (readonly [T, string])[],
  get: () => T,
  choose: (value: T) => boolean,
): Setting {
  return {
    now: () => ({ value: get(), name: choices.find(([value]) => value === get())![1] }),
    find: (given) => choices.find(([value]) => value === given)?.[0],
    holds: (given) => choices.some(([value]) => value === given),
    set(value) {
      const before = get();
      if (choose(value as T)) return true;
      // The store shows it until the page closes; a bot's change is kept or isn't made.
      choose(before);
      return false;
    },
  };
}

const MODES = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const satisfies readonly (readonly [ModeChoice, string])[];
const SIZES = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
] as const;
const SWITCH = [
  ["on", "On"],
  ["off", "Off"],
] as const;
const deviceSwitch = (of: typeof useShowCommands) =>
  choice(
    SWITCH,
    () => (of.get() ? "on" : "off"),
    (value) => of.set(value === "on"),
  );

/** The theme for each appearance, as one value. */
const themes = () => {
  const { light, dark } = store().get();
  return JSON.stringify([light, dark]);
};
const themeName = (id: unknown) =>
  store()
    .catalog()
    .find((theme) => theme.id === id)?.name;
/** The two themes a value names, as `themes` writes them; undefined for one there isn't. */
function themesOf(value: string): [light: string, dark: string] | undefined {
  try {
    const both: unknown = JSON.parse(value);
    return Array.isArray(both) && both.length === 2 && both.every((id) => themeName(id))
      ? (both as [string, string])
      : undefined;
  } catch {
    return undefined;
  }
}

const SETTINGS: Record<PageSetting, Setting> = {
  appearance: choice(
    MODES,
    () => store().get().mode,
    (mode) => store().chooseMode(mode),
  ),
  theme: {
    now() {
      const { light, dark } = store().get();
      const [inLight, inDark] = [themeName(light) ?? light, themeName(dark) ?? dark];
      const name = light === dark ? inLight : `${inLight} in light and ${inDark} in dark`;
      return { value: themes(), name };
    },
    find(given) {
      const all = store().catalog();
      const id = (
        all.find((theme) => theme.name === given) ??
        all.find((theme) => theme.name.toLowerCase() === given.toLowerCase())
      )?.id;
      return id && JSON.stringify([id, id]);
    },
    holds: (value) => themesOf(value) !== undefined,
    set(value, bridge) {
      const before = store().get();
      const [light, dark] = themesOf(value)!;
      const kept =
        light === dark
          ? applyTheme(bridge, light)
          : store().putBack({ mode: before.mode, light, dark });
      if (!kept) store().putBack(before);
      return kept;
    },
    choices: () =>
      store()
        .catalog()
        .map((theme) => theme.name),
    // As a pick in the gallery: an edit that has changed is finished first, an untouched one closes.
    busy: () => themePanel.changedEdit() !== null || !themePanel.allowsChoice(),
  },
  your_messages: choice<BubbleChoice>(
    BUBBLE_CHOICES,
    () => store().get().bubbles,
    (bubbles) => store().chooseBubbles(bubbles),
  ),
  sidebar_pictures: choice(
    SIZES,
    () => store().get().sidebarPictures,
    (size) => store().chooseSidebarPictures(size),
  ),
  show_commands: deviceSwitch(useShowCommands),
  show_thinking: deviceSwitch(useShowThinking),
};

/** Carries out what the host asks of this page's own settings. */
export async function answerAppSetting(
  bridge: ClawtrateBridge,
  ask: AppSettingAsk<PageSetting>,
): Promise<AppSettingAnswer> {
  if (ask.do === "read")
    return {
      settings: PAGE_SETTINGS.map((setting) => {
        const choices = SETTINGS[setting].choices?.();
        return { setting, name: SETTINGS[setting].now().name, ...(choices && { choices }) };
      }),
    };
  const setting = SETTINGS[ask.setting];
  const back = ask.do === "put-back";
  const value = back ? ask.value : setting.find(ask.value);
  if (value === undefined || !setting.holds(value)) {
    const choices = setting.choices?.();
    return { refused: "not-found", ...(choices && { choices }) };
  }
  if (setting.now().value !== value && setting.busy?.()) return { refused: "busy" };
  return changeAppSetting(
    setting.now,
    (next) => setting.set(next, bridge),
    value,
    back ? ask.was : undefined,
  );
}
