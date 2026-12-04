import { runHook } from "./hooks.js";

/**
 * Screen one incoming message for injection. Fails closed: if the hook cannot answer,
 * the message is held and nothing downstream runs.
 * The hook receives { content } and returns { flagged: boolean, reason?: string }.
 */
export async function screenMessage(config, text) {
  try {
    const verdict = await runHook(config.hooks.screen, { content: text });
    if (typeof verdict.flagged !== "boolean") return { ok: false, held: true, reason: "screen hook gave no verdict" };
    if (verdict.flagged) return { ok: false, held: false, reason: String(verdict.reason || "flagged by the screen hook") };
    return { ok: true };
  } catch (error) {
    return { ok: false, held: true, reason: `screening unavailable: ${error.message}` };
  }
}
