#!/usr/bin/env node
// A made-up program that ends at once while a program it started keeps its output open: that
// one writes a last frame a moment later, then holds the output for ten seconds before it ends.
import { spawn } from "node:child_process";

const held = spawn(
  process.execPath,
  [
    "-e",
    `setTimeout(() => process.stdout.write('{"late":true}\\n'), 100); setTimeout(() => {}, 10_000);`,
  ],
  // On Windows, Node otherwise ends the child when this process exits.
  { stdio: ["ignore", "inherit", "ignore"], detached: process.platform === "win32" },
);
process.stdout.write(`${JSON.stringify({ held: held.pid })}\n`, () => process.exit(0));
