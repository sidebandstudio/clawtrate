export const INSTRUCTION_FILES = ["AGENTS.md", "SOUL.md"] as const;
export type InstructionFile = (typeof INSTRUCTION_FILES)[number];
