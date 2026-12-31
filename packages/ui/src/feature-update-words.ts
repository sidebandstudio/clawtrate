const purpose = {
  botFile: "read this version of the bot file",
  importFiles: "check that the files go to the right bot",
  reference: "add this file without overwriting one with the same name",
  steps: "check these steps before removing them",
  skill: "check this skill before removing it",
  duplicate: "check the original bot before duplicating it",
  export: "check the original bot before exporting it",
  memory: "edit this note",
  formatting: "keep line breaks, spacing, links and formatting",
  provider: "change this choice",
  import: "ask before changes",
  page: "save changes to this page",
  app: "save changes to this page",
};

export type UpdateFeature = keyof typeof purpose;

export function featureUpdateWords(feature: UpdateFeature, computer?: string) {
  const target = feature === "app" || feature === "botFile" ? "app" : "engine";
  const subject =
    target === "app"
      ? "The Clawtrate app on this device"
      : computer
        ? `The engine on ${computer}`
        : "The engine";
  return { target, line: `${subject} needs an update to ${purpose[feature]}.` } as const;
}
