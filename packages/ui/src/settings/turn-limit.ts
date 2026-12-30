export const validMinutes = (minutes: number) =>
  Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;

export const TURN_LIMIT = {
  title: "Stop a reply that runs longer than",
  invalid: "Use a whole number of minutes from 1 to 1440.",
  owner: "Only the owner can change this.",
  all: "For every bot, whichever device started the reply.",
  note: (machine: string) =>
    `At the limit Clawtrate stops the reply so it doesn't hang. The reply ends with a note naming the limit; send a message to pick up where it left off. It applies to every reply on ${machine}, whichever device started it, also to one that is running now: a lower limit can stop it at once.`,
};
