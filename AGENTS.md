# Contributor notes

This repository contains the TypeScript website for 2010scape. Use the actual original HTML/CSS/images from `local/website-reference/2010-07-18/` as the runtime foundation, with additive responsive CSS and server-backed announcements. Do not substitute a recreated theme.

- The reference archive is `local/assets/website_source.7z`; its full extracted tree is `local/website-reference/2010-07-18/`. NEVER commit this archive, extracted Jagex assets, credentials, database files, machine-specific files or runtime data. Derived reference assets remain under gitignored `local/` and are excluded from Docker contexts.
- Keep the website separate from the game server. Use environment-based endpoints rather than importing its source or relying on a sibling checkout at runtime.
- Public news must exclude drafts. Validate and escape submitted content; administrative writes require authentication and CSRF protection. Never provide a committed default administrator password.
- Local development should work without Kubernetes. Production containers must run without root and expose health/readiness checks; production database state must survive pod replacement. PostgreSQL supports shared website state; game worlds remain separately authoritative processes.
- Use Bun and TypeScript, with the runtime pinned in `mise.toml`. Run the project checks and verify the rendered desktop/mobile pages before committing. Include database/authentication/draft-publication coverage.
- Document configuration, archive import and deployment limitations in README/docs. Do not deploy to external infrastructure as part of local development.

- Publishing and forums reuse the original news/devblog/forum templates. `/admin` supports Markdown formatting and previews; `/forums` currently uses the same single website administrator account for posting/moderation, with public reading/search. Do not read game character files from the website. An account database or external auth service is future work. See `docs/publishing-and-forums.md` for audited coverage and limits (2026-10-28).

- `/grand-exchange` and `/hiscores` use original templates. With `GAME_MARKET_URL`, GE reads live guide prices and completed-trade history from the game's read-only `/market` API (`gameMarket` in `src/exchange.ts`); otherwise it shows labeled sample data. Never interpolate missing trading days or fall back to sample prices when the live market fails. With `GAME_API_URL` and `GAME_API_TOKEN` (`src/game-api.ts`), prices, hiscores and account sign-in come from the game's private web API (`gameHiscores` in `src/hiscores.ts`), labeled sample data without it; see `docs/market-and-hiscores.md`.
- `/play` is a full-window frame of the web client; never add a game client download. Phone layout scales the original header painting as a whole (`--s` in `public/site-overrides.css`); `public/menu.js` is the only script on archive pages. Picture uploads are admin-only and typed from their bytes (`src/uploads.ts`).
- Devblog filtering must replace the archived `form#filter` completely; do not inject another form inside it or preserve the archive sanitizer's inert/disabled state. Preserve original filter IDs and button art.

- All captured pages/assets must use native routes from `src/site-routes.ts`; old `/archive/...` paths are compatibility redirects only. Preserve original assets and traversal/symlink protections. Run `bun scripts/audit-native-routes.ts` for the full captured-page inventory. Phone layouts were checked across 16 pages at 320/390/600px; see `docs/native-pages-and-mobile.md`.
- Player sign-in (`src/account-auth.ts`) checks passwords through the game's private API (`src/game-api.ts`); never store or log them, and never give player sessions administrator rights. See `docs/game-accounts.md`.
- OrbStack deployment: `deploy/k8s/redeploy.sh` (namespace `2010scape-web`, Envoy Gateway on 8480).
