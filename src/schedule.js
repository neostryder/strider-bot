/** Local date (YYYY-MM-DD) and hour at a fixed UTC offset, so Arizona time needs no time zone data. */
export function localParts(date, utcOffsetHours) {
  const shifted = new Date(date.getTime() + utcOffsetHours * 3_600_000);
  return { dateText: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() };
}

/** True once per local day, from the digest hour on, when the last digest was on an earlier day. */
export function digestDue(now, timing, lastDateText, digestHour = 21) {
  const { dateText, hour } = localParts(now, timing.utcOffsetHours);
  return hour >= digestHour && lastDateText !== dateText;
}

/** Split text into Discord-sized messages, breaking at a blank line, a newline or a space when it can. */
export function splitMessage(text, limit = 1900) {
  const parts = [];
  let rest = String(text);
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
