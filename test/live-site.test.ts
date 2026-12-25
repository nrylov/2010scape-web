import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { gameHiscores, HISCORE_SKILLS } from "../src/hiscores";

const skills = HISCORE_SKILLS.map(skill => ({ id: skill.id, rank: 1, level: 2, experience: 300 }));
const fake = (async (url: string) => {
  const { pathname, searchParams } = new URL(url);
  if (pathname === "/hiscores") return Response.json({ version: 1, total: 1, rows: [{ rank: 1, name: "alice", level: 2, experience: 300 }] });
  if (searchParams.get("name") === "alice") return Response.json({ version: 1, name: "alice", skills });
  return Response.json({ version: 1, error: "not ranked" }, { status: 404 });
});

test("live hiscores map game rows and profiles", async () => {
  const provider = gameHiscores("http://game/", fake);
  expect((await provider.leaderboard(HISCORE_SKILLS[0]!, 1, 20)).rows[0]!.name).toBe("alice");
  const player = await provider.player("Alice");
  expect(player!.skills).toHaveLength(25);
  expect(player!.totalExperience).toBe(300);
  expect(await provider.player("nobody")).toBeUndefined();
});

test("a game server without the API is an error, not an empty table", async () => {
  const old = gameHiscores("http://game", async () => new Response("Not found", { status: 404 }));
  await expect(old.leaderboard(HISCORE_SKILLS[0]!, 1, 20)).rejects.toThrow();
  await expect(old.player("alice")).rejects.toThrow();
});

test("Play Now fills the window with the client, on the visitor's hostname", async () => {
  const app = await createApp({ databaseUrl: "sqlite://:memory:", webClientUrl: ":8470" });
  const response = await app.handle(new Request("https://studio.example:8480/play"));
  const html = await response.text();
  expect(html).toContain('<iframe src="https://studio.example:8470/"');
  expect(html).not.toContain("download");
  expect(response.headers.get("content-security-policy")).toContain("frame-src https://studio.example:8470;");
  await app.close();
});

test("each listed origin may submit forms, others may not", async () => {
  const app = await createApp({ databaseUrl: "sqlite://:memory:", adminPassword: "test-password", siteOrigin: "https://one.test,https://two.test" });
  const form = await app.handle(new Request("https://two.test/admin/login"));
  const cookie = form.headers.get("set-cookie")!.split(";")[0]!;
  const csrf = /name="csrf" value="([^"]+)"/.exec(await form.text())![1]!;
  const post = (origin: string) => app.handle(new Request("https://two.test/admin/login", {
    method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf, password: "test-password" }),
  }));
  expect((await post("https://evil.test")).status).toBe(403);
  expect((await post("https://two.test")).status).toBe(303);
  await app.close();
});
