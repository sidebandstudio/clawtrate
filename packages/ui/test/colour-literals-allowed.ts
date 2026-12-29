// Every color literal the ui's stylesheets write, by stylesheet and by where it is written (an alpha
// mask, a shadow, or a color something is painted with), each with the reason it is not one of the
// theme's colors (paint-tokens.ts). colour-literals.test.ts holds the stylesheets to exactly this: a
// new literal fails until it is listed here with its reason or made a token, and one taken away
// is taken off the list.

import type { LiteralKind } from "./colour-literals-scan.ts";

export type AllowedLiterals = { reason: string; literals: Record<string, number> };

export const ALLOWED: Record<string, Partial<Record<LiteralKind, AllowedLiterals>>> = {
  "appearance/adjust.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 1,
      },
    },
    shadow: {
      reason: "The Adjust dialog's lift, the same in every theme.",
      literals: {
        "#0001": 2,
        "#0005": 1,
      },
    },
    paint: {
      reason: "The Adjust dialog's backdrop: dark in every theme, over whatever the theme shows.",
      literals: {
        "#05070b9c": 1,
      },
    },
  },
  "appearance/appearance.css": {
    shadow: {
      reason:
        "A theme's swatch and preview card: their edge and lift, drawn over that theme's own colors.",
      literals: {
        "#ffffff1f": 1,
        "rgba(0, 0, 0, 0.1)": 1,
        "rgba(0, 0, 0, 0.18)": 1,
        "rgba(255, 255, 255, 0.14)": 1,
      },
    },
    paint: {
      reason:
        "A theme's swatch, with a gloss drawn over that theme's own colors, and the import box, plain white in every light theme.",
      literals: {
        "#ffffff": 2,
        "rgba(255, 255, 255, 0.13)": 1,
      },
    },
  },
  "appearance/designer/designer.css": {
    shadow: {
      reason: "Studio's card is drawn over its own artwork, the same in every theme.",
      literals: {
        "#00000008": 2,
        "#0001": 1,
        "#0002": 2,
        "#0003": 1,
        "#0007": 2,
        "#03102440": 1,
        "#ffffff42": 1,
      },
    },
    paint: {
      reason: "Studio's card is drawn over its own artwork, the same in every theme.",
      literals: {
        "#00806b": 1,
        "#020709": 1,
        "#020709d9": 1,
        "#030c10fa": 1,
        "#03101459": 1,
        "#05061175": 1,
        "#050611bc": 1,
        "#050611ed": 1,
        "#051016ed": 1,
        "#07101420": 1,
        "#0b0c14": 1,
        "#100e1fab": 1,
        "#101316c9": 1,
        "#181625da": 1,
        "#eef2ffcc": 1,
        "#fff": 1,
        "#ffffff69": 1,
        "#ffffffab": 1,
        white: 4,
      },
    },
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#0008": 1,
        black: 1,
      },
    },
  },
  "appearance/scene-frame.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 21,
        "#0007": 1,
        "#0008": 1,
        "#000a": 1,
        "#000b": 1,
        "#000c": 2,
        "#000d": 2,
        "#000e": 2,
      },
    },
    paint: {
      reason:
        "A framed scene: the light and sky of the picture behind the chat, not one of the app's colors.",
      literals: {
        "#b4d9efaa": 1,
        "#ebfdff": 1,
        "#ffad59": 1,
        "#fff3e3": 1,
        "#fff5d8": 1,
        "#fff8d9": 1,
      },
    },
    shadow: {
      reason: "A framed scene's glow and shade, part of the picture behind the chat.",
      literals: {
        "#0001": 1,
        "#e9fdff55": 1,
        "#ff702b": 1,
      },
    },
  },
  "appearance/scene.css": {
    shadow: {
      reason: "A scene's preview: the shade under its chat, part of the picture of a theme.",
      literals: {
        "#00000017": 1,
        "#0001": 2,
        "#0002": 1,
        "#0003": 1,
      },
    },
  },
  "appearance/wallpaper.css": {
    shadow: {
      reason: "A wallpaper's preview tile's lift, part of the picture of a theme.",
      literals: {
        "#0001": 1,
        "#0002": 1,
      },
    },
  },
  "apps/tile.css": {
    paint: {
      reason: "The icon stays dark against the app's own tint in either theme.",
      literals: { black: 1 },
    },
  },
  "bots/bots.css": {
    shadow: {
      reason: "A switch's knob: its slight lift, the same in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.2)": 1,
      },
    },
    paint: {
      reason: "A switch's knob while it is off: white in every theme, over the switch's own fill.",
      literals: {
        "#fff": 1,
      },
    },
  },
  "connections/connect.css": {
    shadow: {
      reason: "The line of Google's own button (logos/SOURCES.md), the same in every theme.",
      literals: {
        "#747775": 1,
        "#c4c7c5": 1,
      },
    },
    paint: {
      reason:
        "Google's own button (logos/SOURCES.md): its fill and its letters, the same in every theme, since its mark goes on white alone.",
      literals: {
        "#1f1f1f": 1,
        "#5f6368": 1,
        "#f2f2f2": 1,
        "#ffffff": 2,
      },
    },
  },
  "cards/cards.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 4,
      },
    },
  },
  "settings/bot-teams.css": {
    shadow: {
      reason: "The edge of a team's banner and of the faces on it: a night picture in every theme.",
      literals: {
        "#9ccbd32e": 1,
        "#ffffff1c": 1,
      },
    },
    paint: {
      reason:
        "A team's banner: a night picture in every theme, with its own shade, words and button on it.",
      literals: {
        "#0a1a2591": 1,
        "#0a1a25ae": 1,
        "#0b172518": 1,
        "#0d1c28fd": 1,
        "#0e1922": 1,
        "#0e1a21": 1,
        "#0f1e28ef": 1,
        "#1118273d": 1,
        "#13222c": 1,
        "#142633ea": 1,
        "#d6e1e3": 1,
        "#eff6f6": 1,
        "#fff": 3,
      },
    },
  },
  "settings/computer-use.css": {
    shadow: {
      reason: "The drawn Mac's own shadows and edges: a small picture, the same in every theme.",
      literals: {
        "#081b2422": 1,
        "#11182747": 1,
        "#b0b8c3cc": 1,
        "#f1ffff33": 1,
        "#ffffff47": 1,
      },
    },
    paint: {
      reason: "The drawn Mac on the card: a small picture, the same in every theme.",
      literals: {
        "#0002": 1,
        "#0006": 1,
        "#0c1017": 1,
        "#0e1723ed": 1,
        "#122831": 1,
        "#184766": 1,
        "#192840": 1,
        "#194370": 1,
        "#203c59": 1,
        "#229790": 1,
        "#233746ec": 1,
        "#2c798b": 1,
        "#3b96a6": 1,
        "#549fc3": 1,
        "#656e76": 1,
        "#78efc9": 1,
        "#797f88": 1,
        "#949daa": 1,
        "#d1dce7": 1,
        "#fff": 1,
        "#ffffff30": 1,
        "#ffffff63": 1,
      },
    },
  },
  "settings/usage-page.css": {
    paint: {
      reason:
        "The usage chart's second line, a violet the chart's own colors lack: one shade in the dark, one in the light.",
      literals: {
        "#8050b8": 2,
        "#ba9bff": 1,
      },
    },
  },
  "styles/app.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 16,
        "rgb(0 0 0 / 15%)": 2,
        "rgb(0 0 0 / 55%)": 2,
      },
    },
    shadow: {
      reason: "The lift under a bot being dragged, the same in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.13)": 1,
        "rgba(0, 0, 0, 0.2)": 1,
      },
    },
  },
  "styles/conversation.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 17,
        "#0008": 2,
      },
    },
    paint: {
      reason:
        "Controls over a picture: dark with white in every theme, so they read over any picture.",
      literals: {
        "#fff": 2,
        "rgb(0 0 0 / 0.55)": 1,
      },
    },
  },
  "styles/replies.css": {
    paint: {
      reason:
        "A drawn page icon, and the dark backdrop behind an opened page: a miniature document, the same in every theme.",
      literals: {
        "#2659ae": 1,
        "#dae6fd": 2,
        "#f4f7ff": 2,
        "rgb(0 0 0 / 65%)": 1,
        white: 1,
      },
    },
    shadow: {
      reason: "A drawn page icon's shadow: a miniature document, the same in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.25)": 1,
      },
    },
  },
  "styles/tokens.css": {
    paint: {
      reason:
        "The default theme's values for the theme colors: what each token is before a theme is chosen.",
      literals: {
        "#04261f": 2,
        "#06624f": 2,
        "#0a5c3f": 2,
        "#0a6e5c": 4,
        "#0b0c0d": 1,
        "#0d8f77": 2,
        "#0f8a5f": 2,
        "#101112": 2,
        "#111213": 5,
        "#174a8f": 2,
        "#199e70": 1,
        "#1a1b1d": 1,
        "#1c1d1f": 1,
        "#1f2022": 1,
        "#2a6fc9": 2,
        "#3987e5": 1,
        "#3ee6c1": 3,
        "#55575b": 2,
        "#606266": 2,
        "#664600": 2,
        "#6cf0d3": 1,
        "#7fd4b3": 1,
        "#8a3510": 2,
        "#935600": 2,
        "#9a6a00": 2,
        "#9cc3f2": 1,
        "#9d9fa2": 1,
        "#b3261e": 2,
        "#b4b6b9": 1,
        "#c4561f": 2,
        "#c98500": 1,
        "#d95926": 1,
        "#e0e0dd": 2,
        "#f0a37f": 1,
        "#f0b45a": 1,
        "#f0f0ee": 2,
        "#f2c766": 1,
        "#f3f3f2": 2,
        "#f6f6f5": 2,
        "#ff8a80": 1,
        "#ffffff": 12,
        "rgba(0, 0, 0, 0.5)": 1,
        "rgba(10, 110, 92, 0.1)": 4,
        "rgba(147, 86, 0, 0.1)": 2,
        "rgba(147, 86, 0, 0.32)": 2,
        "rgba(17, 18, 19, 0.05)": 2,
        "rgba(17, 18, 19, 0.06)": 2,
        "rgba(17, 18, 19, 0.08)": 2,
        "rgba(17, 18, 19, 0.09)": 2,
        "rgba(17, 18, 19, 0.16)": 2,
        "rgba(17, 18, 19, 0.22)": 2,
        "rgba(179, 38, 30, 0.09)": 4,
        "rgba(179, 38, 30, 0.3)": 2,
        "rgba(240, 180, 90, 0.12)": 1,
        "rgba(240, 180, 90, 0.42)": 1,
        "rgba(255, 138, 128, 0.12)": 2,
        "rgba(255, 138, 128, 0.42)": 1,
        "rgba(255, 255, 255, 0.06)": 1,
        "rgba(255, 255, 255, 0.08)": 2,
        "rgba(255, 255, 255, 0.1)": 1,
        "rgba(255, 255, 255, 0.16)": 1,
        "rgba(62, 230, 193, 0.12)": 2,
      },
    },
    shadow: {
      reason: "The default theme's shadow tokens: what each is before a theme is chosen.",
      literals: {
        "rgba(0, 0, 0, 0.4)": 1,
        "rgba(0, 0, 0, 0.6)": 1,
        "rgba(17, 18, 19, 0.06)": 8,
        "rgba(17, 18, 19, 0.08)": 2,
        "rgba(17, 18, 19, 0.16)": 2,
        "rgba(255, 255, 255, 0.06)": 1,
        "rgba(255, 255, 255, 0.07)": 2,
      },
    },
  },
  "team-chat/open-chat.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 1,
      },
    },
  },
  "work/computer.css": {
    paint: {
      reason: "The computer view shows another screen, and is dark in every theme.",
      literals: {
        "#04261f": 1,
        "#101112": 1,
        "#111213": 1,
        "#1a1b1d": 1,
        "#1c1d1f": 1,
        "#1f2022": 1,
        "#3ee6c1": 2,
        "#9d9fa2": 1,
        "#b4b6b9": 1,
        "#f0b45a": 1,
        "#f3f3f2": 2,
        "#ff8a80": 1,
        "rgba(240, 180, 90, 0.12)": 1,
        "rgba(255, 138, 128, 0.12)": 1,
        "rgba(255, 255, 255, 0.06)": 1,
        "rgba(255, 255, 255, 0.08)": 1,
        "rgba(255, 255, 255, 0.1)": 1,
        "rgba(255, 255, 255, 0.16)": 1,
        "rgba(62, 230, 193, 0.12)": 1,
      },
    },
    shadow: {
      reason: "The computer view shows another screen, and is dark in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.6)": 1,
        "rgba(255, 255, 255, 0.06)": 1,
        "rgba(255, 255, 255, 0.07)": 1,
      },
    },
  },
  "work/docx/docx.css": {
    paint: {
      reason: "Document pages as printed: white paper and the document's own colors.",
      literals: {
        "#06624f": 1,
        "#0a6e5c": 1,
        "#0d8f77": 1,
        "#111213": 2,
        "#55575b": 1,
        "#606266": 1,
        "#935600": 1,
        "#f0f0ee": 1,
        "#ffffff": 4,
        "rgba(10, 110, 92, 0.1)": 1,
        "rgba(147, 86, 0, 0.32)": 1,
        "rgba(17, 18, 19, 0.05)": 1,
        "rgba(17, 18, 19, 0.06)": 1,
        "rgba(17, 18, 19, 0.08)": 1,
        "rgba(17, 18, 19, 0.12)": 1,
        "rgba(17, 18, 19, 0.16)": 1,
        "rgba(17, 18, 19, 0.24)": 1,
      },
    },
  },
  "work/files.css": {
    mask: {
      reason: "An alpha mask: only its opacity is used, and it is never painted.",
      literals: {
        "#000": 4,
      },
    },
    paint: {
      reason: "A page preview's paper: pages are drawn on white in every theme.",
      literals: {
        "#ffffff": 4,
      },
    },
    shadow: {
      reason: "A page preview's shadow on its paper, the same in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.28)": 1,
      },
    },
  },
  "widgets/widget.css": {
    paint: {
      reason: "A widget as the iPhone draws it: the phone's own colors, the same in every theme.",
      literals: {
        "#0a6e5c": 1,
        "#111213": 1,
        "#1c1d1f": 2,
        "#2e2e2e": 1,
        "#3ee6c1": 1,
        "#55575b": 1,
        "#935600": 1,
        "#b3261e": 1,
        "#b4b6b9": 1,
        "#c8ffe8": 1,
        "#f0b45a": 1,
        "#f3f3f2": 1,
        "#ff8a80": 1,
        "#ffd5d0": 1,
        "#ffe3a6": 1,
        "#fff": 9,
        "rgb(0 0 0 / 0.045)": 1,
        "rgb(0 0 0 / 0.1)": 1,
        "rgb(0 0 0 / 0.22)": 1,
        "rgb(255 255 255 / 0.07)": 1,
        "rgb(255 255 255 / 0.14)": 3,
        "rgb(255 255 255 / 0.2)": 1,
        "rgb(255 255 255 / 0.26)": 1,
        "rgb(255 255 255 / 0.65)": 1,
        "rgb(255 255 255 / 0.82)": 1,
      },
    },
  },
  "work/mac-computer.css": {
    paint: {
      reason: "A screen's letterbox: black, as around any screen.",
      literals: {
        "#000": 1,
      },
    },
  },
  "work/sent-in-chat.css": {
    shadow: {
      reason: "A drawn page icon's shadow: a miniature document, the same in every theme.",
      literals: {
        "rgba(0, 0, 0, 0.25)": 1,
      },
    },
    paint: {
      reason: "A drawn page icon: a miniature document, the same in every theme.",
      literals: {
        "#dae6fd": 1,
        "#f4f7ff": 1,
      },
    },
  },
};
