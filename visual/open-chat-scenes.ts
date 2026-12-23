// The scenes of a bot team's open chat (#4322) the visual tests draw: each a script of who said
// what (`open-chat-helpers.ts`).
import type { TaskFile } from "../packages/engine/src/wire/frames.ts";
import { PLAY_BOTS, TeamPlay } from "./open-chat-helpers.ts";

const PRICE = [
  "**$608,000 to $624,000 is a fair range.** The asking price of $620,000 is near its top.",
  "Three homes on the same street sold since August: $598,000, $611,000 and $627,000. The last one has a second bathroom.",
].join("\n\n");
const TOURS = [
  "**Thursday at 5:30 PM or Saturday at 10:00 AM.** Both are open for a tour of 30 minutes.",
  "Friday is taken all day.",
].join("\n\n");
const CLOSING = [
  "It's worth a tour. Offer less than they ask.",
  "The price is near the top of its range, and the home that sold for more has a second bathroom.",
  "1. Take Saturday at 10:00 AM. There's daylight, and time to see the street.\n2. Ask when the roof was last done.\n3. Start at $608,000.",
].join("\n\n");
const LONG = [
  "**Eleven homes sold nearby since May.** Here are the ones that compare.",
  "### On the same street",
  "- No. 8: $598,000, two bedrooms, sold in August\n- No. 21: $611,000, two bedrooms, sold in September\n- No. 30: $627,000, two bedrooms and a second bathroom, sold in October",
  "### Within half a mile",
  "- $589,000 beside the railway\n- $640,000 with a garage\n- $655,000 with a garage and a new kitchen",
  "No. 21 is the closest match. It has the same plan, and its kitchen is as old as this one.",
].join("\n\n");

const start = (minutesAgo?: number) =>
  new TeamPlay(PLAY_BOTS, "pip", minutesAgo).you("Is 14 Willow Lane worth a tour?");
const asked = (minutesAgo?: number) =>
  start(minutesAgo).wait(20).asks({
    otto: "Is $620,000 a fair price for 14 Willow Lane? Compare it with homes sold nearby.",
    marlow: "When can 14 Willow Lane be toured this week?",
  });
const round = (minutesAgo?: number) =>
  asked(minutesAgo)
    .ends()
    .wait(70)
    .answers("marlow", TOURS, { actions: 4 })
    .ends()
    .wait(60)
    .answers("otto", PRICE, { actions: 9 })
    .wait(20)
    .says(CLOSING);

export const PICTURE: TaskFile = {
  ...{ id: "street", name: "street.png", type: "image/png", size: 184_320 },
};
export const SHEET: TaskFile = {
  ...{ id: "sales", name: "nearby-sales.csv", type: "text/csv", size: 2_310 },
};

export const SCENES = {
  empty: () => new TeamPlay(PLAY_BOTS),
  justSent: () => start(0.1),
  working: () => asked(1.2).ends().did("otto", 4).did("marlow", 3),
  oneAnswered: () =>
    asked(2).ends().did("otto", 7).wait(60).answers("marlow", TOURS, { actions: 4 }).ends(),
  closing: () => round(),
  long: () =>
    round(40)
      .wait(400)
      .you("Compare it with every home sold nearby since May.")
      .wait(12)
      .asks({ otto: "List every home sold near 14 Willow Lane since May." })
      .says("Otto is listing them.")
      .wait(90)
      .answers("otto", LONG, { actions: 11 })
      .wait(9)
      .says("No. 21 is the one to compare with. It sold for $611,000 in September."),
  files: () =>
    asked()
      .ends()
      .wait(70)
      .answers("otto", "Here is the street, and every sale I used.", {
        actions: 6,
        files: [PICTURE, SHEET],
      })
      .ends()
      .wait(30)
      .answers("marlow", TOURS, { actions: 4 })
      .wait(9)
      .says(CLOSING),
  named: () =>
    round(8.5).wait(300).you("How many bathrooms does No. 21 have?", "otto").did("otto", 1),
  namedAnswered: () =>
    round()
      .wait(300)
      .you("How many bathrooms does No. 21 have?", "otto")
      .wait(40)
      .answers("otto", "One, on the first floor.", { actions: 2 }),
  stoppedThere: () =>
    round()
      .wait(300)
      .you("How many bathrooms does No. 21 have?", "otto")
      .wait(20)
      .stoppedThere("otto"),
  needs: () =>
    asked(3)
      .ends()
      .needs("otto", { kind: "approval", command: "sort -t, -k3 nearby-sales.csv" })
      .needs("marlow", {
        kind: "question",
        prompt: "Which day suits you for the tour?",
        options: ["Thursday at 5:30 PM", "Saturday at 10:00 AM"],
      }),
  oneSettled: () =>
    asked(3)
      .ends()
      .needs("otto", { kind: "approval", command: "sort -t, -k3 nearby-sales.csv" })
      .needs("marlow", {
        kind: "question",
        prompt: "Which day suits you for the tour?",
        options: ["Thursday at 5:30 PM", "Saturday at 10:00 AM"],
      })
      .wait(60)
      .settled("otto", "accept"),
  usedUp: () => asked(4).ends().did("otto", 4).wait(50).usedUp("marlow").ends(),
  withoutOne: () =>
    asked(12)
      .ends()
      .wait(50)
      .usedUp("marlow")
      .ends()
      .wait(60)
      .answers("otto", PRICE, { actions: 9 })
      .wait(15)
      .says("The price is fair, near the top of its range. I don't have a time for the tour yet."),
  late: () =>
    asked(40)
      .ends()
      .wait(50)
      .usedUp("marlow")
      .ends()
      .wait(60)
      .answers("otto", PRICE, { actions: 9 })
      .wait(15)
      .says("The price is fair, near the top of its range. I don't have a time for the tour yet.")
      .wait(1500)
      .answers("marlow", TOURS, { actions: 6, late: true })
      .wait(15)
      .says("Now there's a time: take Saturday at 10:00 AM. The price is as I said."),
  beforeStop: () =>
    asked(3)
      .ends()
      .wait(50)
      .answers("marlow", TOURS, { actions: 4 })
      .ends()
      .needs("otto", { kind: "approval", command: "sort -t, -k3 nearby-sales.csv" }),
  stopped: () =>
    asked(3)
      .ends()
      .wait(50)
      .answers("marlow", TOURS, { actions: 4 })
      .needs("otto", { kind: "approval", command: "sort -t, -k3 nearby-sales.csv" })
      .wait(30)
      .stop(),
  notGiven: () =>
    start()
      .line("Otto wasn't given what was said here: it joined the team after this chat began.")
      .asks({ otto: "Is $620,000 a fair price for 14 Willow Lane?" })
      .ends(),
} satisfies Record<string, () => TeamPlay>;
export type SceneName = keyof typeof SCENES;

export const SIX = [
  { id: "pip", name: "Pip the Coordinator" },
  { id: "otto", name: "Otto of Nearby Home Prices" },
  { id: "marlow", name: "Marlow, Tours and Calendars" },
  { id: "ada", name: "Ada for Mortgages and Rates" },
  { id: "basil", name: "Basil, Inspections and Repairs" },
  { id: "cleo", name: "Cleo Reads Every Contract Twice" },
] as const;
const ASK_SIX = {
  otto: "Is $620,000 a fair price?",
  marlow: "When can it be toured?",
  ada: "What would the loan cost a month?",
  basil: "What usually needs repair in a home from 1962?",
  cleo: "What does the listing leave out?",
};
export const sixWorking = () =>
  new TeamPlay(SIX, "pip", 3)
    .you("Is 14 Willow Lane worth a tour?")
    .wait(15)
    .asks(ASK_SIX)
    .ends()
    .wait(40)
    .answers("marlow", TOURS, { actions: 4 })
    .ends()
    .needs("cleo", { kind: "approval", command: "pdftotext listing.pdf" });
export const sixClosing = () =>
  new TeamPlay(SIX, "pip", 20)
    .you("Is 14 Willow Lane worth a tour?")
    .wait(15)
    .asks(ASK_SIX)
    .ends()
    .wait(40)
    .answers("marlow", TOURS, { actions: 4 })
    .ends()
    .wait(20)
    .answers("ada", "About $3,150 a month with 20 percent down.", { actions: 2 })
    .ends()
    .wait(20)
    .usedUp("basil")
    .ends()
    .wait(20)
    .answers("cleo", "It doesn't say when the roof was done.", { actions: 5 })
    .ends()
    .wait(20)
    .answers("otto", PRICE, { actions: 9 })
    .wait(20)
    .says(CLOSING);
