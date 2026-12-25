/** The game's private website API (version 1). Only this server talks to it; the token never reaches a browser. */
export interface GameApi {
  /** Base address ending in /v1. */
  base: string;
  /** fetch with the token attached. */
  fetch: (url: string | URL, init?: RequestInit) => Promise<Response>;
}

export function gameApi(url: string | undefined, token: string | undefined, fetcher: typeof fetch = fetch): GameApi | undefined {
  token = token?.trim();
  if (!url || !token) return;
  const base = new URL(url.replace(/\/*$/, "") + "/v1");
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) throw new Error("GAME_API_URL must be a plain http(s) address");
  return {
    base: base.href,
    fetch: (target, init = {}) => {
      // The token goes to the configured game server and nowhere else.
      if (new URL(target).origin !== base.origin) throw new Error("Refusing to send the game token elsewhere");
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return fetcher(String(target), { ...init, headers, redirect: "error" });
    },
  };
}
