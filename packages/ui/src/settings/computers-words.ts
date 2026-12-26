// What Settings › Computers' list says. Pure, so the phone can take them too.

export const computersWords = {
  live: "Where your bots live",
  pairedWith: (name: string) => `Paired with ${name}`,
  noBots: "No bots yet",
  more: (count: number) => `and ${count} more`,
  paired: "Paired",
  add: "Add computer",
  // A row's line before its bots: this computer where the bots live, and one reached over SSH.
  thisDevice: "This device",
  ssh: "SSH",
  foot: "Open a computer to check its connection or switch to it.",
};
