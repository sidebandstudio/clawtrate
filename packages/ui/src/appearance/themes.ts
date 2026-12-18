// The gallery's themes: each one a light and a dark palette. Clawtrate is the app's own colours,
// which the stylesheet already holds; every other theme is painted over them.

import { oklch, paletteFrom, type Mode } from "./colour.ts";
import type { ThemePalette } from "./theme-overrides.ts";
import type { Layout, ThemeSettings } from "./theme-settings.ts";

/** Light or weather that moves beside the chat, as a layout's Atmosphere and Light name them. */
export type Alive = Pick<Layout, "effect" | "aura">;

export type Theme = ThemeSettings & {
  id: string;
  name: string;
  light: ThemePalette;
  dark: ThemePalette;
  /** Made or imported on this device, not one of the gallery's own. */
  saved?: true;
  /** Made by the theme designer here, which refines it rather than starting a new one. */
  designed?: true;
  /**
   * A gallery theme's light or weather for each appearance that has one, moving Gentle beside the
   * chat over its full picture, with no layout. Never stored: a copy keeps only its record.
   */
  alive?: Partial<Record<Mode, Alive>>;
};

const glints: Alive = { effect: "none", aura: "glints" };
const weather = (effect: Alive["effect"]): Alive => ({ effect, aura: "none" });
/** The same in light and dark. */
const both = (alive: Alive) => ({ light: alive, dark: alive });
/** In dark only: pale weather on a light sky can't be seen, so it never runs there. */
const darkOnly = (alive: Alive) => ({ dark: alive });

/** The app's own theme: nothing is painted over the stylesheet. */
export const DEFAULT_THEME_ID = "clawtrate";

const clawtrate: Theme = {
  id: DEFAULT_THEME_ID,
  name: "Clawtrate",
  // Sun on the harbour's water.
  alive: both(glints),
  light: paletteFrom("light", {
    canvas: "#ffffff",
    accent: "#0a6e5c",
    second: "#29ddbd",
    sidebar: "#f6f6f5",
    text: "#111213",
  }),
  dark: paletteFrom("dark", {
    canvas: "#101112",
    accent: "#3ee6c1",
    second: "#046c63",
    sidebar: "#0b0c0d",
    text: "#f3f3f2",
  }),
};

const sundown: Theme = {
  id: "sundown",
  name: "Sundown",
  scene: "cape",
  light: paletteFrom("light", {
    canvas: "#fff9f4",
    sidebar: "#f6ece6",
    accent: "#ab4626",
    second: "#8e62b6",
    message: "#ffbe91",
    text: "#2e2030",
  }),
  dark: paletteFrom("dark", {
    canvas: "#15141b",
    sidebar: "#101016",
    accent: "#ffb589",
    second: "#ad87de",
    message: "#ffb589",
    text: "#f7f3f2",
  }),
};

const downtown: Theme = {
  id: "downtown",
  name: "Downtown",
  scene: "city",
  // Rain on the neon street.
  alive: darkOnly(weather("rain")),
  light: paletteFrom("light", {
    canvas: "#faf9ef",
    sidebar: "#efefd9",
    accent: "#3a398a",
    second: "#ff2796",
    message: "#fff168",
  }),
  dark: paletteFrom("dark", {
    canvas: "#100f1b",
    sidebar: "#0a0911",
    accent: "#fff33d",
    second: "#09ebfc",
    message: "#fff339",
    text: "#f3f1fc",
  }),
};

// Five palettes ported whole (see the credits), each role as OKLCH lightness, chroma and hue.
const iris: Theme = {
  id: "iris",
  name: "Iris",
  // Stars over the night peaks.
  alive: darkOnly(weather("stars")),
  light: {
    canvas: oklch(0.976531, 0.003855, 303.226),
    sidebar: oklch(0.941387, 0.014687, 300.474),
    raised: oklch(0.953326, 0.004536, 307.676),
    text: oklch(0.222003, 0.03479, 328.979),
    muted: oklch(0.543042, 0.018894, 325.652),
    accent: oklch(0.525348, 0.15373, 294.176),
    message: oklch(0.897143, 0.028558, 299.758),
    second: oklch(0.516084, 0.185229, 340.776),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.637823, 0.237287, 25.436),
  },
  dark: {
    canvas: oklch(0.225975, 0.031062, 293.741),
    sidebar: oklch(0.266743, 0.044689, 294.138),
    raised: oklch(0.335291, 0.026008, 296.394),
    text: oklch(0.990339, 0.008411, 325.64),
    muted: oklch(0.640465, 0.016197, 304.171),
    accent: oklch(0.671712, 0.169136, 293.929),
    message: oklch(0.399975, 0.086965, 294.177),
    second: oklch(0.789904, 0.130063, 337.621),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.655108, 0.221148, 23.473),
  },
};

const ocean: Theme = {
  id: "ocean",
  name: "Ocean",
  // Snow on the peaks and ice.
  alive: darkOnly(weather("snow")),
  light: {
    canvas: oklch(0.974199, 0.002856, 241.597),
    sidebar: oklch(0.939254, 0.01193, 241.729),
    raised: oklch(0.951058, 0.002962, 258.339),
    text: oklch(0.222003, 0.03479, 328.979),
    muted: oklch(0.541555, 0.017468, 323.531),
    accent: oklch(0.536684, 0.120219, 247.01),
    message: oklch(0.895373, 0.023469, 241.913),
    second: oklch(0.493961, 0.08175, 201.584),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.637823, 0.237287, 25.436),
  },
  dark: {
    canvas: oklch(0.242641, 0.024125, 250.573),
    sidebar: oklch(0.290387, 0.032043, 247.274),
    raised: oklch(0.348439, 0.019942, 253.696),
    text: oklch(0.990339, 0.008411, 325.64),
    muted: oklch(0.652227, 0.01149, 273.31),
    accent: oklch(0.758933, 0.105833, 241.548),
    message: oklch(0.445224, 0.056936, 243.413),
    second: oklch(0.793363, 0.105022, 199.893),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.655108, 0.221148, 23.473),
  },
};

const grove: Theme = {
  id: "grove",
  name: "Grove",
  // Motes drifting through the pines.
  alive: both(weather("pollen")),
  light: {
    canvas: oklch(0.972369, 0.005497, 157.15),
    sidebar: oklch(0.936464, 0.014601, 163.554),
    raised: oklch(0.949276, 0.004496, 159.002),
    text: oklch(0.222003, 0.03479, 328.979),
    muted: oklch(0.540472, 0.014944, 326.176),
    accent: oklch(0.523295, 0.112292, 158.089),
    message: oklch(0.891377, 0.026164, 164.929),
    second: oklch(0.535028, 0.106403, 77.549),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.637823, 0.237287, 25.436),
  },
  dark: {
    canvas: oklch(0.260865, 0.02152, 162.75),
    sidebar: oklch(0.309925, 0.032827, 160.944),
    raised: oklch(0.363192, 0.016572, 165.32),
    text: oklch(0.990339, 0.008411, 325.64),
    muted: oklch(0.666747, 0.004239, 187.292),
    accent: oklch(0.796228, 0.133058, 157.319),
    message: oklch(0.470111, 0.067221, 158.676),
    second: oklch(0.791603, 0.129713, 83.299),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.655108, 0.221148, 23.473),
  },
};

const ember: Theme = {
  id: "ember",
  name: "Ember",
  // Embers over the dunes.
  alive: both(weather("embers")),
  light: {
    canvas: oklch(0.976527, 0.002685, 60.725),
    sidebar: oklch(0.942267, 0.01151, 50.785),
    raised: oklch(0.953321, 0.002701, 42.266),
    text: oklch(0.222003, 0.03479, 328.979),
    muted: oklch(0.543023, 0.017316, 331.964),
    accent: oklch(0.552831, 0.129438, 44.656),
    message: oklch(0.899296, 0.022939, 49.163),
    second: oklch(0.516323, 0.161628, 24.82),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.637823, 0.237287, 25.436),
  },
  dark: {
    canvas: oklch(0.245899, 0.019144, 42.044),
    sidebar: oklch(0.293349, 0.029554, 46.882),
    raised: oklch(0.351262, 0.01565, 37.592),
    text: oklch(0.990339, 0.008411, 325.64),
    muted: oklch(0.654017, 0.009505, 13.287),
    accent: oklch(0.762174, 0.124117, 52.082),
    message: oklch(0.447961, 0.061874, 50.849),
    second: oklch(0.747955, 0.135578, 29.432),
    warning: oklch(0.772406, 0.172798, 65.367),
    error: oklch(0.655108, 0.221148, 23.473),
  },
};

const blossom: Theme = {
  id: "blossom",
  name: "Blossom",
  // Petals falling from the blossoms.
  alive: both(weather("petals")),
  light: {
    canvas: oklch(0.982446, 0.010114, 325.653),
    sidebar: oklch(0.928886, 0.031178, 322.592),
    raised: oklch(0.988235, 0.005049, 325.615),
    text: oklch(0.325698, 0.116116, 325.037),
    muted: oklch(0.494754, 0.190937, 354.544),
    accent: oklch(0.591646, 0.217985, 0.584),
    message: oklch(0.926746, 0.037898, 332.6),
    second: oklch(0.591646, 0.217985, 0.584),
    warning: oklch(0.76859, 0.164659, 70.08),
    error: oklch(0.627117, 0.248974, 7.734),
  },
  dark: {
    canvas: oklch(0.22813, 0.020366, 307.469),
    sidebar: oklch(0.185778, 0.019368, 322.159),
    raised: oklch(0.279864, 0.021572, 309.532),
    text: oklch(0.980735, 0.004092, 301.426),
    muted: oklch(0.880303, 0.03077, 342.696),
    accent: oklch(0.460685, 0.185347, 4.099),
    message: oklch(0.273791, 0.025541, 309.079),
    second: oklch(0.460685, 0.185347, 4.099),
    warning: oklch(0.76859, 0.164659, 70.08),
    error: oklch(0.458704, 0.169677, 3.815),
  },
};

/** A theme made from a background and an accent for each appearance, and a second colour. */
function seeded(
  name: string,
  light: [canvas: string, accent: string, second: string],
  dark: [canvas: string, accent: string, second: string],
  alive?: Theme["alive"],
): Theme {
  const of = (mode: Mode, [canvas, accent, second]: [string, string, string]) =>
    paletteFrom(mode, { canvas, accent, second });
  return {
    id: name.toLowerCase(),
    name,
    light: of("light", light),
    dark: of("dark", dark),
    ...(alive && { alive }),
  };
}

/**
 * The gallery, in its order. Each drawn scene moves the same way wherever it is used: night skies
 * with stars, ice with snow, petals falling, an island's water with glints. Stars, snow and rain
 * move in dark only. Sundown and Graphite stay still.
 */
export const THEMES: readonly Theme[] = [
  clawtrate,
  sundown,
  iris,
  ocean,
  grove,
  ember,
  downtown,
  blossom,
  seeded(
    "Moonrise",
    ["#f7f6ff", "#6249c9", "#e891be"],
    ["#11132b", "#aeb5ff", "#b85292"],
    darkOnly(weather("stars")),
  ),
  seeded(
    "Lagoon",
    ["#ecf9f7", "#007273", "#79a8f6"],
    ["#09232b", "#63efd9", "#366ee7"],
    both(glints),
  ),
  seeded(
    "Solstice",
    ["#fff8ec", "#a4470b", "#f6ab40"],
    ["#292019", "#ffca73", "#e74c3c"],
    darkOnly(weather("snow")),
  ),
  seeded("Graphite", ["#f7f7f6", "#4c5460", "#bcbec4"], ["#111113", "#e3e5ea", "#71747e"]),
  seeded(
    "Orchid",
    ["#fff5fe", "#8e358a", "#a898e1"],
    ["#271625", "#ffa4d9", "#9661de"],
    both(weather("petals")),
  ),
  seeded(
    "Afterglow",
    ["#fff3ef", "#be3942", "#ffb161"],
    ["#21182a", "#ff9878", "#a95dcd"],
    both(glints),
  ),
];
