# Where each provider logo came from

The marks in `ProviderLogo.tsx`, one path each on a 24 × 24 grid, copied unchanged from two widely used open-source icon sets on 2026-11-27 (Ollama and LM Studio on 2026-12-03). A one-colour mark is drawn in the text colour (`currentColor`), so it reads on the dark and the light background; Claude and MiniMax are drawn in their brand colours from Simple Icons.

| Logo           | Set and file                                        | Where the set took it from                                                      | Licence                                                                             |
| -------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| OpenAI         | Lobe Icons 1.106.0, `icons/openai.svg`              | OpenAI's mark                                                                   | MIT (LobeHub)                                                                       |
| xAI            | Lobe Icons 1.106.0, `icons/xai.svg`                 | xAI's mark                                                                      | MIT (LobeHub)                                                                       |
| Claude         | Simple Icons 16.38.1, `icons/claude.svg`, `D97757`  | claude.ai                                                                       | CC0 1.0                                                                             |
| GitHub Copilot | Simple Icons 16.38.1, `icons/githubcopilot.svg`     | GitHub's Primer icons, `copilot-24` (primer.style/foundations/icons/copilot-24) | MIT, as Simple Icons records it                                                     |
| MiniMax        | Simple Icons 16.38.1, `icons/minimax.svg`, `E73562` | MiniMax's own repository, `MiniMax-AI/MiniMax-01`, `figures/minimax.svg`        | MiniMax's own terms, as Simple Icons records them (simple-icons pull request 13982) |
| OpenRouter     | Simple Icons 16.38.1, `icons/openrouter.svg`        | openrouter.ai                                                                   | CC0 1.0                                                                             |
| OpenCode       | Simple Icons 16.38.1, `icons/opencode.svg`          | OpenCode's own repository, `packages/identity/mark.svg`                         | CC0 1.0                                                                             |
| Ollama         | Simple Icons 16.38.1, `icons/ollama.svg`            | Ollama's own repository, `ollama/ollama` issue 2152                             | CC0 1.0                                                                             |
| LM Studio      | Simple Icons 16.38.1, `icons/lmstudio.svg`          | lmstudio.ai, `lmstudio_icon2.svg`                                               | CC0 1.0                                                                             |

Lobe Icons: the npm package `@lobehub/icons-static-svg` (github.com/lobehub/lobe-icons). Simple Icons: the npm package `simple-icons` (simpleicons.org), whose data file records each icon's source. Their license notices are tracked in [`tools/credits/manual.json`](../../../../../tools/credits/manual.json) and generated into [`THIRD_PARTY_NOTICES.md`](../../../../../THIRD_PARTY_NOTICES.md) and the shipped app notices by `pnpm credits:build`.

A provider without a logo here is still offered, under the gateway's own name, with the first letter of that name in place of a logo.
