import { afterEach, expect, test } from "bun:test";
import { createApp } from "../src/app";

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });

const origin = "http://localhost";
async function fixture() {
  const app = await createApp({ databaseUrl: "sqlite://:memory:", adminPassword: "editor password" });
  apps.push(app);
  const form = (path: string, cookie: string, fields: Record<string, string>) =>
    app.handle(new Request(origin + path, { method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }));
  const start = await app.handle(new Request(origin + "/admin/login"));
  const anonymous = start.headers.get("set-cookie")!.split(";")[0]!;
  const startToken = /name="csrf" value="([^"]+)"/.exec(await start.text())![1]!;
  const cookie = (await form("/admin/login", anonymous, { csrf: startToken, password: "editor password" })).headers.get("set-cookie")!.split(";")[0]!;
  const csrf = /name="csrf" value="([^"]+)"/.exec(await (await app.handle(new Request(origin + "/admin", { headers: { cookie } }))).text())![1]!;
  const upload = (bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + "/admin/uploads", { method: "POST", headers: { cookie, origin, "x-csrf-token": csrf, "content-length": String(bytes.length), ...headers }, body: bytes }));
  return { app, cookie, csrf, form, upload };
}
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("only a signed-in administrator can upload, and only real pictures", async () => {
  const { app, upload } = await fixture();
  expect((await upload(png, { cookie: "" })).status).toBe(403);
  expect((await upload(png, { origin: "http://evil.test" })).status).toBe(403);
  expect((await upload(png, { "x-csrf-token": "wrong" })).status).toBe(403);
  expect((await upload(new TextEncoder().encode('<svg onload="alert(1)"></svg>'))).status).toBe(415);
  expect((await upload(png, { "content-length": String(5 * 1024 * 1024) })).status).toBe(413);
  const saved = await upload(png);
  expect(saved.status).toBe(200);
  const { url } = (await saved.json()) as { url: string };
  const served = await app.handle(new Request(origin + url));
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);
});

test("headline pictures are validated, drafts can be previewed and posts deleted", async () => {
  const { app, cookie, csrf, form } = await fixture();
  const fields = { csrf, title: "Draft news", body: "Soon.", state: "draft", kind: "news", format: "markdown" };
  expect((await form("/admin/announcements", cookie, { ...fields, image: "javascript:alert(1)" })).status).toBe(400);
  expect((await form("/admin/announcements", cookie, { ...fields, icon: "../../x" })).status).toBe(400);
  expect((await form("/admin/announcements", cookie, { ...fields, image: "/assets/site/a.png" })).status).toBe(303);
  const [row] = await app.store.list(true);
  const preview = (who: string) => app.handle(new Request(`${origin}/admin/announcements/${row!.id}/preview`, { headers: { cookie: who } }));
  expect(await (await preview(cookie)).text()).toContain("Soon.");
  expect((await preview("")).status).toBe(303);
  await form(`/admin/announcements/${row!.id}/delete`, cookie, { csrf });
  expect(await app.store.list(true)).toHaveLength(1);
  await form(`/admin/announcements/${row!.id}/delete`, "", { csrf, confirm: "yes" });
  expect(await app.store.list(true)).toHaveLength(1);
  await form(`/admin/announcements/${row!.id}/delete`, cookie, { csrf, confirm: "yes" });
  expect(await app.store.list(true)).toHaveLength(0);
});
