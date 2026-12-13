# Security

Clawtrate runs bots on a person's own machine, through agent programs that run tools with real access, so a security problem in Clawtrate can put someone's computer or accounts at risk. Please report one privately.

## Reporting a vulnerability

Use GitHub's private reporting: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to [the form](https://github.com/sidebandstudio/clawtrate/security/advisories/new). Only the maintainers can see the report. Do not open a public issue, pull request or discussion about it.

Say what you found, how to reproduce it, and what someone could do with it. A short proof of concept against an engine of your own, with the scripted agent, helps most.

## What it covers

The desktop app, the web preview host, the engine (`@clawtrate/engine`), `@clawtrate/engine-client`, `@clawtrate/core`, `@clawtrate/ui`, the iPhone app and the tools under `tools/`. A problem in Claude Code, Codex or OpenClaw itself belongs to that project. Clawtrate is an independent project and is not affiliated with any of them.

## Versions

Clawtrate is in beta on macOS. Fixes land on `main`.
