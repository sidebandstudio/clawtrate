// What Settings › Computers' list says. Pure, so the phone can take them too.

export const computersWords = {
  live: "Where your bots live",
  pairedWith: (name: string) => `Paired with ${name}`,
  noBots: "No bots yet",
  more: (count: number) => `and ${count} more`,
  pendingRemoval: (computer = "that computer", unlisted = false) =>
    `This device wasn't removed yet. Clawtrate tries again when it next connects to ${computer}.` +
    (unlisted ? ` You can also remove it on ${computer}, in its list of devices.` : ""),
  // On Linux, with no keyring to seal them.
  noKeyring:
    "This computer's keyring isn't available, so the computers you add are kept only until Clawtrate quits.",
  paired: "Paired",
  add: "Add computer",
  // A row's line before its bots: this computer where the bots live, and one reached over SSH.
  thisDevice: "This device",
  ssh: "SSH",
  foot: "Open a computer to check its connection or switch to it.",
};
