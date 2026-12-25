import type { SQL } from "bun";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ArchiveSite } from "./archive";
import type { ForumActor } from "./forum";
import { escape } from "./forum/view";
import type { GameApi } from "./game-api";
import { sqlTransaction } from "./sql-transactions";

/** Sign-in with a game account. The game checks the password; the website keeps only a session. */
export interface AccountAuthDependencies {
  sql: SQL;
  archive?: ArchiveSite;
  game?: GameApi;
  /** Accepted form origins; the request's own when unset. */
  origins?: string[];
  secureCookie?: boolean;
  headers?: HeadersInit;
  now?: () => number;
}

const LIFETIME = 7 * 24 * 60 * 60 * 1000;
/** How long a session is trusted for reading before asking the game whether the password changed. */
const RECHECK = 60_000;
const WINDOW = 15 * 60_000;
const random = () => randomBytes(32).toString("hex");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const equal = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); };
/** A path on this site only: browsers treat "//", backslashes and stripped control characters as other hosts. */
export const safeReturn = (value: string | null) => value && /^\/(?!\/)[\x21-\x5b\x5d-\x7e]{0,500}$/.test(value) ? value : "/forums";
const title = (name: string) => name.replace(/_/g, " ").replace(/\b[a-z]/g, c => c.toUpperCase());
class AuthError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export async function createAccountAuth(deps: AccountAuthDependencies) {
  const now = deps.now ?? Date.now;
  await sqlTransaction(deps.sql, async tx => {
    if (deps.sql.options.adapter === "postgres") await tx`SELECT pg_advisory_xact_lock(2010625)`;
    await tx`CREATE TABLE IF NOT EXISTS account_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, csrf TEXT NOT NULL, stamp TEXT NOT NULL, checked_at BIGINT NOT NULL, expires_at BIGINT NOT NULL)`;
    await tx`CREATE INDEX IF NOT EXISTS account_sessions_account ON account_sessions(account_id)`;
    await tx`CREATE TABLE IF NOT EXISTS account_auth_limits (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at BIGINT NOT NULL)`;
  });
  const headers = new Headers(deps.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "same-origin");
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");

  // __Host- cookies cannot be set from another subdomain or over plain HTTP.
  const prefix = deps.secureCookie ? "__Host-" : "";
  const SESSION = `${prefix}scape_account`, FORM = `${prefix}scape_account_form`;
  const cookie = (req: Request, name: string) => req.headers.get("cookie")?.split(";").map(p => p.trim()).find(p => p.startsWith(name + "="))?.slice(name.length + 1) ?? "";
  const setCookie = (name: string, value: string, age: number) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${deps.secureCookie ? "; Secure" : ""}`;

  /** Whether the account still exists with the same password. Undefined when the game cannot say. */
  async function current(account: string, stamp: string): Promise<boolean | undefined> {
    if (!deps.game) return;
    try {
      const response = await deps.game.fetch(`${deps.game.base}/accounts/${account}`, { signal: AbortSignal.timeout(3000) });
      const body = await response.json() as { version?: number; stamp?: unknown };
      if (body?.version !== 1) return;
      if (response.status === 404) return false;
      return response.ok && typeof body.stamp === "string" ? body.stamp === stamp : undefined;
    } catch { return; }
  }

  /** The signed-in player. Anything that writes is confirmed with the game first and refused if it cannot be. */
  async function authenticate(req: Request): Promise<ForumActor | undefined> {
    const token = cookie(req, SESSION);
    if (!/^[a-f0-9]{64}$/.test(token)) return;
    const [row] = await deps.sql`SELECT account_id, name, csrf, stamp, checked_at FROM account_sessions WHERE token_hash=${digest(token)} AND expires_at>${now()}`;
    if (!row) return;
    const write = !["GET", "HEAD"].includes(req.method);
    if (write || Number(row.checked_at) <= now() - RECHECK) {
      const valid = await current(String(row.account_id), String(row.stamp));
      if (valid === false) { await deps.sql`DELETE FROM account_sessions WHERE account_id=${row.account_id}`; return; }
      if (valid === undefined && write) return;
      if (valid) await deps.sql`UPDATE account_sessions SET checked_at=${now()} WHERE token_hash=${digest(token)}`;
    }
    return { id: `player:${row.account_id}`, name: title(String(row.name)), csrf: String(row.csrf), role: "member" };
  }

  async function rate(key: string, limit: number) {
    const at = now(), expiry = at + WINDOW;
    // Invented names each leave a row; clearing here keeps the table to one window's worth.
    await deps.sql`DELETE FROM account_auth_limits WHERE expires_at<${at}`;
    const rows = await deps.sql`INSERT INTO account_auth_limits(id,attempts,expires_at) VALUES(${key},1,${expiry}) ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN account_auth_limits.expires_at<${at} THEN 1 ELSE account_auth_limits.attempts+1 END, expires_at=CASE WHEN account_auth_limits.expires_at<${at} THEN ${expiry} ELSE account_auth_limits.expires_at END RETURNING attempts`;
    if (Number(rows[0].attempts) > limit) throw new AuthError("Too many sign-in attempts. Please try again in 15 minutes.", 429);
  }

  async function render(heading: string, body: string) {
    const template = await deps.archive?.template("secure.runescape.com", "m=weblogin/loginform20bd.html");
    if (!template) return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(heading)}</title><link rel="stylesheet" href="/forum.css"></head><body class="forum-app"><main><h1>${escape(heading)}</h1>${body}</main></body></html>`;
    return new HTMLRewriter()
      .on("title", { element(e) { e.setInnerContent(escape(heading), { html: true }); } })
      .on("h1.plaque", { element(e) { e.setInnerContent(escape(heading), { html: true }); } })
      .on("#login_panel", { element(e) { e.setInnerContent(body, { html: true }); } })
      .on(".buttons", { element(e) { e.setInnerContent('<p><a href="/">Home</a> · <a href="/play">Play</a> · <a href="/forums">Forums</a></p>', { html: true }); } })
      .on("#warning", { element(e) { e.setInnerContent("<p>Use your 2010scape game account. New players: create one by logging in to the game with a new username.</p>", { html: true }); } })
      .on("head", { element(e) { e.append('<link rel="stylesheet" href="/forum.css">', { html: true }); } })
      .on("body", { element(e) { e.setAttribute("class", (e.getAttribute("class") ?? "") + " forum-account-page"); } })
      .transform(new Response(template)).text();
  }

  async function readForm(req: Request) {
    if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type") ?? "")) throw new AuthError("Submit the account form.", 415);
    const reader = req.body?.getReader();
    if (!reader) throw new AuthError("Missing form data.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) { await reader.cancel(); throw new AuthError("Form too large.", 413); }
      chunks.push(value);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  }

  async function signIn(username: string, password: string) {
    if (!deps.game) throw new AuthError("Game account sign-in is not configured yet.", 503);
    let status: number, identity: { version?: unknown; account?: unknown; name?: unknown; stamp?: unknown };
    try {
      const response = await deps.game.fetch(`${deps.game.base}/auth/verify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(8000),
      });
      status = response.status;
      identity = await response.json() as typeof identity;
    } catch { throw new AuthError("The game account service is temporarily unavailable.", 503); }
    if (status === 401 && identity?.version === 1) throw new AuthError("The game name or password is incorrect.", 401);
    if (status === 429) throw new AuthError("Too many sign-in attempts. Please try again in 15 minutes.", 429);
    const { account, name, stamp } = identity ?? {};
    if (status !== 200 || identity?.version !== 1 || typeof account !== "string" || !/^[a-z0-9_]{1,12}$/.test(account)
      || typeof name !== "string" || !/^[a-z0-9 _]{1,12}$/i.test(name) || typeof stamp !== "string" || !/^[a-f0-9]{64}$/.test(stamp))
      throw new AuthError("The game account service is temporarily unavailable.", 503);
    return { account, name, stamp };
  }

  const fields = (csrf: string, returnTo: string) => `<input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="returnTo" value="${escape(returnTo)}">`;

  async function handle(req: Request): Promise<Response | undefined> {
    const url = new URL(req.url), path = url.pathname.replace(/\/$/, "");
    if (path !== "/account" && !path.startsWith("/account/")) return;
    const responseHeaders = new Headers(headers), head = req.method === "HEAD";
    const page = async (heading: string, body: string, status = 200) => new Response(head ? null : await render(heading, body), { status, headers: responseHeaders });
    const redirect = (to: string) => { responseHeaders.set("Location", to); return new Response(null, { status: 303, headers: responseHeaders }); };
    try {
      if (!["GET", "HEAD", "POST"].includes(req.method)) { responseHeaders.set("Allow", "GET, HEAD, POST"); return new Response(null, { status: 405, headers: responseHeaders }); }
      if (!["/account", "/account/login", "/account/logout"].includes(path)) throw new AuthError("Account page not found.", 404);
      if (req.method === "POST") {
        if (!(deps.origins ?? [url.origin]).includes(req.headers.get("origin") ?? "")) throw new AuthError("Invalid request origin.", 403);
        const data = await readForm(req);
        if (path === "/account/logout") {
          // Logging out must work while the game is down, so it reads the session directly.
          const token = cookie(req, SESSION);
          const [row] = await deps.sql`SELECT csrf FROM account_sessions WHERE token_hash=${digest(token)}`;
          if (!row || !equal(data.get("csrf") ?? "", String(row.csrf))) throw new AuthError("Your form has expired. Reload the page and try again.", 403);
          await deps.sql`DELETE FROM account_sessions WHERE token_hash=${digest(token)}`;
          responseHeaders.append("Set-Cookie", setCookie(SESSION, "", 0));
          return redirect("/account/login");
        }
        if (path !== "/account/login") throw new AuthError("Account action not found.", 404);
        const form = cookie(req, FORM);
        if (!form || !equal(data.get("csrf") ?? "", form)) throw new AuthError("Your form has expired. Reload the page and try again.", 403);
        const username = (data.get("username") ?? "").trim().toLowerCase(), password = data.get("password") ?? "";
        if (!/^[a-z0-9 _]{1,12}$/.test(username) || !/^[\x20-\x7e]{1,20}$/.test(password))
          throw new AuthError("Use your game name (up to 12 letters, numbers and spaces) and password (up to 20 characters).");
        // Per name only: visitors share one address here. The game has its own limits as well.
        const limit = `name:${digest(username.replace(/ /g, "_"))}`;
        await rate(limit, 10);
        const identity = await signIn(username, password);
        const token = random(), at = now();
        await sqlTransaction(deps.sql, async tx => {
          await tx`DELETE FROM account_sessions WHERE expires_at<${at} OR token_hash=${digest(cookie(req, SESSION))}`;
          await tx`INSERT INTO account_sessions(token_hash,account_id,name,csrf,stamp,checked_at,expires_at) VALUES(${digest(token)},${identity.account},${identity.name},${random()},${identity.stamp},${at},${at + LIFETIME})`;
        });
        responseHeaders.append("Set-Cookie", setCookie(SESSION, token, LIFETIME / 1000));
        responseHeaders.append("Set-Cookie", setCookie(FORM, "", 0));
        return redirect(safeReturn(data.get("returnTo")));
      }
      const actor = await authenticate(req);
      if (path === "/account/logout") return redirect("/account");
      if (path === "/account") {
        if (!actor) return redirect("/account/login");
        return page("Your 2010scape Account", `<div class="forum-account-content"><p>Signed in as <strong>${escape(actor.name)}</strong>.</p><p><a href="/forums">Visit the forums</a></p><form method="post" action="/account/logout"><input type="hidden" name="csrf" value="${escape(actor.csrf)}"><button type="submit">Log out of the website</button></form></div>`);
      }
      const existing = cookie(req, FORM), token = /^[a-f0-9]{64}$/.test(existing) ? existing : random();
      responseHeaders.append("Set-Cookie", setCookie(FORM, token, 3600));
      return page("Log in to 2010scape", `<form class="forum-account-content" method="post" action="/account/login">${fields(token, safeReturn(url.searchParams.get("returnTo")))}<p><label for="username">Game name</label><br><input id="username" name="username" maxlength="12" autocomplete="username" required></p><p><label for="password">Password</label><br><input id="password" name="password" type="password" maxlength="20" autocomplete="current-password" required></p><button type="submit">Log in</button></form>`);
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      return page("Account message", `<div class="forum-account-content"><p role="alert">${escape(error.message)}</p><p><a href="/account/login">Try again</a></p></div>`, error.status);
    }
  }
  return { handle, authenticate };
}
