/**
 * Intake rules: decide whether a Discord message is a question for Strider.
 *
 * A message is a plain object so the rules can be tested without Discord:
 *   { channelId, authorId, authorIsBot, content, mentionsBot, repliesToBot, history }
 * `history` lists earlier messages in the same thread or reply chain, oldest first, each with
 * { authorId, authorIsBot }. Strider's own messages count as bot messages.
 */

const MENTION = /<@!?\d+>/g;

export function trailingBotRun(history) {
  let run = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (!history[i].authorIsBot) break;
    run += 1;
  }
  return run;
}

export function parseQuestion(content, urgentMarker) {
  let text = String(content ?? "").replace(MENTION, " ").replace(/\s+/g, " ").trim();
  let urgent = false;
  if (urgentMarker && text.toLowerCase().startsWith(urgentMarker.toLowerCase())) {
    urgent = true;
    text = text.slice(urgentMarker.length).trim();
  }
  return { text, urgent };
}

export function decide(message, { config, limiter, paused = false }) {
  if (message.channelId !== config.channelId) return { action: "ignore", reason: "wrong_channel" };
  if (!message.mentionsBot && !message.repliesToBot) return { action: "ignore", reason: "not_addressed" };
  if (paused) return { action: "ignore", reason: "paused" };

  const asker = config.allow.get(String(message.authorId));
  if (!asker) return { action: "ignore", reason: "not_allow_listed" };
  if (Boolean(message.authorIsBot) !== (asker.kind === "bot")) return { action: "ignore", reason: "kind_mismatch" };

  if (message.authorIsBot) {
    const run = trailingBotRun(message.history ?? []) + 1;
    if (run > config.limits.botTurnCap) return { action: "ignore", reason: "bot_turn_cap" };
  }

  const parsed = parseQuestion(message.content, config.urgentMarker);
  const { urgent } = parsed;
  const text = parsed.text || (message.attachmentCount > 0 ? "(see the attached file)" : "");
  if (!text) return { action: "ignore", reason: "empty" };
  if (text.length > config.limits.maxMessageChars) return { action: "ignore", reason: "too_long" };

  if (!limiter.take(asker.id)) return { action: "limited", reason: "rate_limited", asker };

  return { action: "handle", question: text, urgent, asker };
}
