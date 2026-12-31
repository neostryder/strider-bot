/** Events logged after the previous digest, or in the last day when there has been none. */
export function eventsSince(events, sinceIso, now) {
  const since = sinceIso ? Date.parse(sinceIso) : now.getTime() - 86_400_000;
  return events.filter((event) => Date.parse(event.ts) > since && Date.parse(event.ts) <= now.getTime());
}

/**
 * Build the daily digest of the live Q&A as a short markdown brief for the optional digest hook.
 * It lists every answer that was posted. Blocked or held messages are counted, never quoted.
 */
export function buildDigest(events, dateText, ownerName) {
  const day = events;
  const answered = day.filter((event) => ["quote_answer", "answered", "approved", "edited"].includes(event.type));
  const count = (type) => day.filter((event) => event.type === type).length;
  const lines = [
    "---",
    "type: brief",
    `title: Live chat digest for ${dateText}`,
    "topics: [live-chat, digest]",
    `summary: ${answered.length} question(s) answered in the live channel on ${dateText}.`,
    "---",
    "",
    `# Live chat digest for ${dateText}`,
    "",
    `- Questions asked: ${count("question")}`,
    `- Answered from cleared documents: ${count("quote_answer")}`,
    `- Answered without review: ${count("answered")}`,
    `- Passed to ${ownerName} to answer: ${count("held_for_owner")}`,
    `- Drafts approved by ${ownerName}: ${count("approved")}`,
    `- Drafts edited by ${ownerName} before posting: ${count("edited")}`,
    `- Declined, to be answered another way: ${count("rejected")}`,
    `- Messages held or blocked by screening: ${count("screen_blocked")}`,
    "",
  ];
  if (answered.length > 0) {
    lines.push("## Questions and answers", "");
    for (const event of answered) {
      const text = event.type === "quote_answer" ? `Answered from ${event.sources.join(", ")}.` : event.answer;
      lines.push(`- **${event.asker}:** ${event.question ?? "(see source documents)"}`, `  - ${String(text).replace(/\n+/g, " ")}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
