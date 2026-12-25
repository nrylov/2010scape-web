import { afterEach, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { safeReturn } from "../src/account-auth";
import { gameApi } from "../src/game-api";
import { renderRichText } from "../src/richtext";

const stamp = "a".repeat(64);
let apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });

async function setup() {
  const game = { stamp, down: false, calls: [] as { path: string; auth: string | null }[] };
  const fake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    game.calls.push({ path, auth: new Headers(init?.headers).get("authorization") });
    if (game.down) throw new Error("down");
    if (path === "/v1/auth/verify") {
      const { password } = JSON.parse(String(init!.body));
      return password === "secret" ? Response.json({ version: 1, account: "some_one", name: "some one", stamp: game.stamp })
        : Response.json({ version: 1, error: "invalid credentials" }, { status: 401 });
    }
    if (path === "/v1/accounts/some_one") return Response.json({ version: 1, stamp: game.stamp });
    return Response.json({ version: 1, error: "no" }, { status: 404 });
  }) as typeof fetch;
  const app = await createApp({ databaseUrl: "sqlite://:memory:", adminPassword: "admin-test-password", secureCookie: true, siteOrigin: "https://site.test", gameApiUrl: "http://game:43596", gameApiToken: "t0ken", gameFetch: fake });
  apps.push(app);
  return { app, game };
}
const cookies = (response: Response) => response.headers.getSetCookie().map(c => c.split(";")[0]!).filter(c => !c.endsWith("=")).join("; ");
const post = (path: string, cookie: string, form: Record<string, string>, origin = "https://site.test") => new Request("https://site.test" + path, {
  method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form),
});
const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)![1]!;

async function signIn(app: Awaited<ReturnType<typeof createApp>>, password = "secret", origin?: string) {
  const page = await app.handle(new Request("https://site.test/account/login"));
  const csrf = csrfOf(await page.text());
  return app.handle(post("/account/login", cookies(page), { csrf, username: "Some One", password, returnTo: "/forums/boards/general/new" }, origin));
}
async function thread(app: Awaited<ReturnType<typeof createApp>>, cookie: string) {
  const form = await (await app.handle(new Request("https://site.test/forums/boards/general/new", { headers: { cookie } }))).text();
  return app.handle(post("/forums/boards/general/threads", cookie, { csrf: csrfOf(form), title: "Hello", body: "![me](https://tracker.example/x.png)" }));
}

test("a game account signs in, posts and logs out", async () => {
  const { app, game } = await setup();
  const signed = await signIn(app);
  expect(signed.status).toBe(303);
  expect(signed.headers.get("location")).toBe("/forums/boards/general/new");
  const session = signed.headers.getSetCookie().find(c => c.startsWith("__Host-scape_account="))!;
  expect(session).toContain("HttpOnly");
  expect(session).toContain("Secure");
  const cookie = cookies(signed);
  const created = await thread(app, cookie);
  expect(created.status).toBe(303);
  const shown = await (await app.handle(new Request("https://site.test" + created.headers.get("location")))).text();
  expect(shown).toContain("Some One");
  expect(shown).toContain('href="https://tracker.example/x.png"');
  expect(shown).not.toContain('src="https://tracker.example');
  // A player is never an administrator.
  expect((await app.handle(new Request("https://site.test/admin", { headers: { cookie } }))).headers.get("location")).toBe("/admin/login");
  expect(game.calls.every(call => call.auth === "Bearer t0ken")).toBe(true);
  const account = await (await app.handle(new Request("https://site.test/account", { headers: { cookie } }))).text();
  expect((await app.handle(post("/account/logout", cookie, { csrf: csrfOf(account) }))).status).toBe(303);
  expect((await app.handle(new Request("https://site.test/account", { headers: { cookie } }))).headers.get("location")).toBe("/account/login");
});

test("wrong passwords, foreign origins and missing form tokens are refused", async () => {
  const { app } = await setup();
  expect((await signIn(app, "nope")).status).toBe(401);
  expect((await signIn(app, "secret", "https://evil.test")).status).toBe(403);
  expect((await app.handle(post("/account/login", "", { csrf: "x", username: "some one", password: "secret" }))).status).toBe(403);
  for (let i = 0; i < 9; i++) await signIn(app, "nope");
  expect((await signIn(app, "secret")).status).toBe(429);
});

test("a changed password ends the session, and nothing is written while the game cannot confirm it", async () => {
  const { app, game } = await setup();
  const cookie = cookies(await signIn(app));
  const form = await (await app.handle(new Request("https://site.test/forums/boards/general/new", { headers: { cookie } }))).text();
  const write = () => app.handle(post("/forums/boards/general/threads", cookie, { csrf: csrfOf(form), title: "Hi", body: "Hi" }));
  game.down = true;
  expect((await write()).status).toBe(401);
  game.down = false;
  expect((await write()).status).toBe(303);
  game.stamp = "b".repeat(64);
  expect((await write()).status).toBe(401);
  game.stamp = stamp;
  expect((await write()).status).toBe(401);
});

test("return addresses stay on this site and the token stays with the game", () => {
  for (const bad of ["//evil.test", "https://evil.test", "/\\evil.test", "/\t/evil.test", "/ x", "/a\r\nSet-Cookie: x"]) expect(safeReturn(bad)).toBe("/forums");
  expect(safeReturn("/forums/threads/1?page=2")).toBe("/forums/threads/1?page=2");
  expect(() => gameApi("http://game:43596", "t")!.fetch("http://evil.test/v1")).toThrow();
  expect(gameApi("http://game:43596", " ")).toBeUndefined();
});

test("staff and news pictures still render", () => {
  expect(renderRichText("![a](https://img.test/a.png)")).toContain("<img");
  expect(renderRichText("![a](https://img.test/a.png)", 0, false)).not.toContain("<img");
});
