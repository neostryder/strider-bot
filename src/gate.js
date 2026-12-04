import { runHook } from "./hooks.js";

/**
 * The outgoing gate: every reply is checked before it can post. Fails closed.
 * The hook receives { text, kind } and returns { ok: boolean, reasons?: string[] }.
 */
export async function gateReply(config, text, kind) {
  try {
    const verdict = await runHook(config.hooks.gate, { text, kind });
    if (typeof verdict.ok !== "boolean") return { ok: false, reasons: ["gate hook gave no verdict"] };
    return { ok: verdict.ok, reasons: Array.isArray(verdict.reasons) ? verdict.reasons.map(String) : [] };
  } catch (error) {
    return { ok: false, reasons: [`gate unavailable: ${error.message}`] };
  }
}
