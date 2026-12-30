// Widgets as a bot would write them, for the tests and the pictures. Every name is invented.
import type { WidgetData, WidgetDesign } from "../src/widgets.ts";

/** 2027-01-05, 9:12 in New York. */
export const NOW = Date.parse("2027-01-05T09:12:00-05:00");
export const BUTTON_CONTROLS =
  "\0\t\n\r\u001f\u007f\u0085\u009f\u061c\u200e\u200f\u202a\u202e\u2066\u2069";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const SAMPLES: Record<string, { design: WidgetDesign; data: WidgetData }> = {
  meeting: {
    design: {
      name: "Next up",
      tint: "blue",
      sizes: {
        small: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "calendar" },
                { type: "time", at: "{next.at}", show: "left", style: "label", tone: "tint" },
              ],
            },
            { type: "space" },
            { type: "text", text: "{next.title}", style: "title", lines: 3 },
            { type: "text", text: "{next.time} · {next.place}", style: "note" },
          ],
        },
        medium: {
          type: "row",
          align: "start",
          gap: "large",
          items: [
            {
              type: "column",
              items: [
                { type: "time", at: "{next.at}", show: "left", style: "label", tone: "tint" },
                { type: "text", text: "{next.title}", style: "title", lines: 3 },
                { type: "space" },
                { type: "text", text: "{next.time} · {next.place}", style: "note" },
              ],
            },
            {
              type: "column",
              items: [
                { type: "text", text: "Later", style: "label" },
                {
                  type: "list",
                  each: "later",
                  max: 3,
                  empty: "Nothing else today",
                  row: {
                    type: "column",
                    gap: "none",
                    items: [
                      { type: "text", text: "{title}" },
                      { type: "text", text: "{time}", style: "note" },
                    ],
                  },
                },
              ],
            },
          ],
        },
        rectangular: {
          type: "column",
          gap: "none",
          items: [
            { type: "time", at: "{next.at}", show: "left", style: "note" },
            { type: "text", text: "{next.title}", style: "title" },
            { type: "text", text: "{next.time} · {next.place}", style: "note" },
          ],
        },
        inline: { type: "text", text: "{next.time} {next.title}" },
      },
    },
    data: {
      values: {
        next: {
          title: "Garden plan with Priya",
          time: "9:30 AM",
          place: "Room 4",
          at: "2027-01-05T09:30:00-05:00",
        },
        later: [
          { title: "Dentist", time: "1:15 PM" },
          { title: "Call the seed shop", time: "3:00 PM" },
        ],
      },
      later: [
        {
          at: Date.parse("2027-01-05T10:00:00-05:00"),
          values: {
            next: {
              title: "Dentist",
              time: "1:15 PM",
              place: "Elm Street",
              at: "2027-01-05T13:15:00-05:00",
            },
            later: [{ title: "Call the seed shop", time: "3:00 PM" }],
          },
        },
      ],
    },
  },
  training: {
    design: {
      name: "Squat",
      tint: "violet",
      freshMinutes: 60 * 24 * 7,
      sizes: {
        small: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "dumbbell" },
                { type: "text", text: "Squat", style: "label" },
              ],
            },
            { type: "text", text: "{best} lb", style: "figure" },
            { type: "text", text: "{change}", style: "note", tone: "good" },
            { type: "chart", points: "{weeks}" },
          ],
        },
        medium: {
          type: "row",
          gap: "large",
          items: [
            {
              type: "column",
              items: [
                { type: "text", text: "Squat", style: "label" },
                { type: "text", text: "{best} lb", style: "figure" },
                { type: "text", text: "{change}", style: "note", tone: "good" },
                { type: "space" },
                { type: "text", text: "Next: {next}", style: "note", lines: 2 },
              ],
            },
            { type: "chart", points: "{weeks}", ends: true },
          ],
        },
      },
    },
    data: {
      values: {
        best: 225,
        change: "Up 15 lb in 8 weeks",
        next: "Thursday, 5 × 5 at 205",
        weeks: [
          ["Nov 10", 195],
          ["Nov 17", 200],
          ["Nov 24", 200],
          ["Dec 1", 210],
          ["Dec 8", 205],
          ["Dec 15", 215],
          ["Dec 22", 220],
          ["Dec 29", 225],
        ],
      },
    },
  },
  water: {
    design: {
      name: "Water",
      tint: "sky",
      sizes: {
        small: {
          type: "column",
          align: "center",
          items: [
            { type: "meter", value: "{ml}", max: "{goal}", shape: "ring", text: "{glasses}" },
            { type: "text", text: "{ml} of {goal} ml", style: "note" },
          ],
        },
        circular: { type: "meter", value: "{ml}", max: "{goal}", text: "{glasses}" },
        inline: { type: "text", text: "{glasses} of 8 glasses" },
      },
    },
    data: { values: { ml: 1250, goal: 2000, glasses: 5 } },
  },
  servers: {
    design: {
      name: "Home server",
      tint: "lime",
      freshMinutes: 30,
      sizes: {
        small: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "server" },
                { type: "text", text: "Home server", style: "label" },
              ],
            },
            { type: "text", text: "{state}", style: "title", tone: "{tone}" },
            { type: "space" },
            { type: "text", text: "Disk {disk}%", style: "note" },
            { type: "meter", value: "{disk}", max: 100 },
            { type: "text", text: "Memory {memory}%", style: "note" },
            { type: "meter", value: "{memory}", max: 100 },
          ],
        },
        medium: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "server" },
                { type: "text", text: "Home server", style: "label" },
                { type: "space" },
                { type: "text", text: "{state}", style: "label", tone: "{tone}" },
              ],
            },
            { type: "space" },
            {
              type: "list",
              each: "services",
              max: 3,
              row: {
                type: "row",
                items: [
                  { type: "icon", icon: "{icon}", tone: "{tone}" },
                  { type: "text", text: "{name}" },
                  { type: "space" },
                  { type: "text", text: "{says}", style: "note" },
                ],
              },
            },
          ],
        },
      },
    },
    data: {
      values: {
        state: "1 thing to look at",
        tone: "warn",
        disk: 81,
        memory: 46,
        services: [
          { name: "Photos", icon: "checkCircle", tone: "good", says: "Up 41 days" },
          { name: "Backups", icon: "warning", tone: "warn", says: "Last ran Sunday" },
          { name: "Media", icon: "checkCircle", tone: "good", says: "Up 6 days" },
        ],
      },
    },
  },
  parcel: {
    design: {
      name: "Seed order",
      tint: "yellow",
      sizes: {
        small: {
          type: "column",
          items: [
            { type: "icon", icon: "box", large: true },
            { type: "space" },
            { type: "text", text: "{where}", style: "title", lines: 2 },
            { type: "meter", value: "{step}", max: 4, shape: "steps" },
            { type: "text", text: "Due {due}", style: "note" },
          ],
        },
        rectangular: {
          type: "column",
          items: [
            { type: "text", text: "{where}", style: "title" },
            { type: "meter", value: "{step}", max: 4, shape: "steps" },
            { type: "text", text: "Due {due}", style: "note" },
          ],
        },
      },
    },
    data: { values: { where: "Out for delivery", step: 3, due: "today by 6 PM" } },
  },
  trip: {
    design: {
      name: "Lisbon",
      tint: "pink",
      fill: "tint",
      sizes: {
        small: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "plane" },
                { type: "text", text: "Lisbon", style: "label" },
              ],
            },
            { type: "space" },
            { type: "time", at: "{leaves}", show: "days", style: "hero" },
            { type: "text", text: "days to go", style: "label" },
          ],
        },
      },
    },
    data: { values: { leaves: "2027-01-22T18:40:00-05:00" } },
  },
  spending: {
    design: {
      name: "January",
      tint: "green",
      sizes: {
        medium: {
          type: "row",
          gap: "large",
          items: [
            {
              type: "column",
              items: [
                { type: "text", text: "Left this month", style: "label" },
                { type: "text", text: "${left}", style: "figure" },
                { type: "meter", value: "{spent}", max: "{budget}" },
                { type: "text", text: "${spent} of ${budget} spent", style: "note" },
              ],
            },
            {
              type: "column",
              items: [
                {
                  type: "list",
                  each: "groups",
                  max: 4,
                  row: {
                    type: "row",
                    items: [
                      { type: "icon", icon: "{icon}" },
                      { type: "text", text: "{name}" },
                      { type: "space" },
                      { type: "text", text: "${spent}", tone: "quiet" },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    },
    data: {
      values: {
        left: 1184,
        spent: 616,
        budget: 1800,
        groups: [
          { name: "Food", icon: "cart", spent: 212 },
          { name: "Travel", icon: "train", spent: 148 },
          { name: "Home", icon: "house", spent: 171 },
          { name: "Fun", icon: "film", spent: 85 },
        ],
      },
    },
  },
  morning: {
    design: {
      name: "Morning",
      tint: "orchid",
      sizes: {
        large: {
          type: "column",
          gap: "medium",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "sun" },
                { type: "text", text: "{day}", style: "label" },
                { type: "space" },
                { type: "text", text: "{weather}", style: "note" },
              ],
            },
            { type: "text", text: "{line}", style: "title", lines: 3 },
            {
              type: "column",
              card: true,
              items: [
                { type: "text", text: "Needs you", style: "label", tone: "warn" },
                {
                  type: "list",
                  each: "needs",
                  max: 2,
                  empty: "Nothing needs you",
                  row: { type: "text", text: "{it}", lines: 2 },
                },
              ],
            },
            { type: "text", text: "Today", style: "label" },
            {
              type: "list",
              each: "today",
              max: 4,
              row: {
                type: "row",
                items: [
                  { type: "text", text: "{time}", tone: "quiet" },
                  { type: "text", text: "{title}" },
                ],
              },
            },
            { type: "space" },
          ],
        },
      },
    },
    data: {
      values: {
        day: "Tuesday",
        weather: "41°, rain after 3",
        line: "A light day. Finish the garden plan before it rains.",
        needs: ["Pick a date for the orchard visit"],
        today: [
          { time: "9:30", title: "Garden plan with Priya" },
          { time: "1:15", title: "Dentist" },
          { time: "3:00", title: "Call the seed shop" },
        ],
      },
    },
  },
  timer: {
    design: {
      name: "Bread",
      tint: "yellow",
      sizes: {
        small: {
          type: "column",
          items: [
            { type: "icon", icon: "clock", large: true },
            { type: "space" },
            { type: "text", text: "{step}", style: "label" },
            { type: "time", at: "{until}", show: "timer", style: "figure" },
            { type: "meter", from: "{since}", to: "{until}" },
            { type: "text", text: "Then {next}", style: "note" },
          ],
        },
        circular: { type: "time", at: "{until}", show: "timer", style: "title" },
      },
    },
    data: {
      values: {
        step: "Second rise",
        since: NOW - 36 * MINUTE,
        until: NOW + 1 * HOUR + 24 * MINUTE,
        next: "bake",
      },
    },
  },
  streak: {
    design: {
      name: "Piano",
      tint: "orchid",
      sizes: {
        medium: {
          type: "row",
          gap: "large",
          items: [
            {
              type: "column",
              items: [
                { type: "icon", icon: "music", large: true },
                { type: "space" },
                { type: "text", text: "{streak} days", style: "figure" },
                { type: "text", text: "{line}", style: "note", lines: 2 },
              ],
            },
            { type: "chart", kind: "dots", points: "{days}" },
          ],
        },
      },
    },
    data: {
      values: {
        streak: 9,
        line: "20 minutes left today",
        days: Array.from({ length: 63 }, (_, day) => [
          "",
          day > 53 ? 25 : (day * 7) % 4 === 0 ? 0 : (day * 13) % 40,
        ]),
      },
    },
  },
  dinner: {
    design: {
      name: "Dinner",
      tint: "pink",
      sizes: {
        medium: {
          type: "column",
          items: [
            {
              type: "row",
              items: [
                { type: "icon", icon: "fork" },
                { type: "text", text: "Tonight", style: "label" },
                { type: "space" },
                { type: "text", text: "{minutes} min", style: "note" },
              ],
            },
            { type: "text", text: "{dish}", style: "headline", lines: 2 },
            { type: "space" },
            {
              type: "row",
              gap: "medium",
              items: [
                {
                  type: "button",
                  text: "Swap it",
                  say: "Swap tonight’s dinner, {dish}, for something else",
                  icon: "repeat",
                },
                {
                  type: "button",
                  text: "Shopping list",
                  say: "What do I need to buy for {dish}?",
                  icon: "cart",
                },
              ],
            },
          ],
        },
      },
    },
    data: { values: { dish: "Miso salmon with greens", minutes: 25 } },
  },
};
