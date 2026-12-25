import { expect, test } from "bun:test";
import { renderRichText } from "../src/richtext";
import { lookupBudget } from "../src/lookup-budget";

test("hostile markup renders quickly", () => {
  const started = performance.now();
  for (const post of ["[".repeat(20_000), "![".repeat(10_000), "[a](".repeat(5_000)]) renderRichText(post);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("ordinary links still work and visitor lookups are bounded", () => {
  expect(renderRichText("[guide](https://example.com/a)")).toContain('href="https://example.com/a"');
  const allow = lookupBudget(2);
  expect([allow(), allow(), allow()]).toEqual([true, true, false]);
});
