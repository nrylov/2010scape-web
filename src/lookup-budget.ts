/** How many uncached lookups a minute visitors' own choice of words (item searches, player names) may cause.
    It is kept well under the game's limit, so ordinary pages still load when somebody hammers these. */
export function lookupBudget(perMinute = 120) {
  let times: number[] = [];
  return () => {
    const at = Date.now();
    times = times.filter(time => time > at - 60_000);
    if (times.length >= perMinute) return false;
    times.push(at);
    return true;
  };
}
