# Game accounts and the private game API

With `GAME_API_URL` and `GAME_API_TOKEN` set, the website backend reads Grand Exchange prices and hiscores from the
game's token-protected website API (game repository `docs/web-api.md`) and players sign in with their game account.
Browsers never reach that API or see the token. This replaces `GAME_HISCORES_URL`; `GAME_MARKET_URL` still works for a
game server without the API.

## Sign-in

- `/account/login` sends name and password to the game over `POST /v1/auth/verify`. The website stores neither.
  Accounts are created by the game (first login with a new name), not here.
- Sessions: random token, only its hash stored, 7 days, `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax`; forms
  need a token and an allowed `Origin`.
- A password change ends the account's sessions. It is checked before every write (refused if the game cannot be
  reached) and at most a minute late on reads.
- 10 sign-in attempts per name per 15 minutes here, successful ones included, plus the game's own limits.
- Players are forum members. Game rights give nothing; a forum administrator can promote or ban. Website
  administration stays behind `/admin` and its own password.
- Pictures in members' posts are links, so a post cannot make readers' browsers contact another server.

## Limits to know

- Item searches and player-name lookups that are not cached are limited to 120 a minute each for all visitors together.

- Visitors all arrive from one address behind Envoy on OrbStack, so there are no per-visitor limits. Posting is
  limited per account and to 30 a minute in total. Anybody can create game accounts.
- Cookies are shared between ports of a host name, so other services on this Mac receive the session cookie
  (scripts cannot read it). Use a separate host name if one of them is not trusted.
- Character profile pictures are not implemented.
