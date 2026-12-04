import { randomUUID } from "node:crypto";
import { gateReply } from "./gate.js";
import { runHook } from "./hooks.js";
import { inQuietHours } from "./quiet.js";
import { answerFromQuotes, verifyQuotes } from "./quote.js";
import { screenMessage } from "./screen.js";

/**
 * The answering pipeline. `io` supplies two functions:
 *   post(ref, text)    posts a message in the thread the question came from
 *   notifyOwner(text)  tells the owner something that needs attention
 * `approver.request(pending)` asks the owner to approve a draft.
 */
export function createPipeline({ config, corpus, store, io, approver, now = () => new Date() }) {
  const approvedNote = () => `Draft approved by ${config.owner.name}.`;

  async function handleQuestion({ asker, question, urgent, ref, history = [] }) {
    store.log("question", { asker: asker.name, urgent, length: question.length });

    const screen = await screenMessage(config, question);
    if (!screen.ok) {
      store.log("screen_blocked", { asker: asker.name, held: screen.held, reason: screen.reason });
      await io.notifyOwner(`Strider ${screen.held ? "held" : "blocked"} a message from ${asker.name}: ${screen.reason}`);
      return { status: screen.held ? "held" : "blocked" };
    }

    const quoted = answerFromQuotes(corpus, question);
    if (quoted && verifyQuotes(corpus, quoted.passages)) {
      const gate = await gateReply(config, quoted.reply, "quote");
      if (gate.ok) {
        await io.post(ref, quoted.reply);
        store.log("quote_answer", { asker: asker.name, question, sources: quoted.sources });
        return { status: "answered", route: "quote" };
      }
      store.log("quote_gate_failed", { asker: asker.name, reasons: gate.reasons, sources: quoted.sources });
      await io.notifyOwner(`A quote-only reply for ${asker.name} failed the gate: ${gate.reasons.join("; ")}`);
      return { status: "gate_failed", route: "quote" };
    }

    return startDraft({ asker, question, urgent, ref, history });
  }

  async function startDraft({ asker, question, urgent, ref, history }) {
    const quiet = inQuietHours(now(), config.timing);
    const ownerName = config.owner.name;
    await io.post(ref, quiet && !urgent
      ? `${ownerName} is offline overnight. I have noted your question, and the answer will come in the morning.`
      : `${ownerName} has been asked about this. I will post the answer here once it is approved.`);
    store.log("holding", { asker: asker.name, quiet, urgent });

    if (!config.hooks.draft) {
      await io.notifyOwner(`${asker.name} asked something with no pre-cleared answer: ${question}`);
      return { status: "holding", route: "none" };
    }

    const hits = corpus.search(question, 5).map((hit) => ({ source: hit.passage.label, text: hit.passage.text }));
    let draft;
    try {
      const result = await runHook(config.hooks.draft, { question, passages: hits, history });
      draft = typeof result.text === "string" ? result.text.trim() : "";
    } catch (error) {
      store.log("draft_failed", { asker: asker.name, reason: error.message });
      await io.notifyOwner(`Drafting failed for ${asker.name}'s question: ${error.message}`);
      return { status: "draft_failed" };
    }
    if (!draft) {
      store.log("draft_empty", { asker: asker.name });
      await io.notifyOwner(`The draft for ${asker.name}'s question came back empty.`);
      return { status: "draft_failed" };
    }

    const gate = await gateReply(config, draft, "draft");
    if (!gate.ok) {
      store.log("draft_gate_failed", { asker: asker.name, reasons: gate.reasons });
      await io.notifyOwner(`A draft for ${asker.name} failed the gate and was not offered for approval: ${gate.reasons.join("; ")}`);
      return { status: "gate_failed", route: "draft" };
    }

    const pending = {
      id: randomUUID(), ref, asker: asker.name, question, draft, urgent, quiet,
      createdAt: now().toISOString(), followedUp: false,
    };
    store.savePending(pending);
    store.log("draft_created", { id: pending.id, asker: asker.name, urgent, quiet });
    await approver.request(pending);
    return { status: "pending", id: pending.id };
  }

  async function resolveApproval(id, decision) {
    const pending = store.pending.get(id);
    if (!pending) return { status: "unknown" };

    if (decision.action === "approve") {
      await io.post(pending.ref, `${pending.draft}\n\n${approvedNote()}`);
      store.removePending(id);
      store.log("approved", { id, asker: pending.asker, question: pending.question, answer: pending.draft });
      return { status: "approved" };
    }

    if (decision.action === "edit") {
      const text = String(decision.text ?? "").trim();
      if (!text) return { status: "empty_edit" };
      const gate = await gateReply(config, text, "edit");
      if (!gate.ok) {
        store.log("edit_gate_failed", { id, reasons: gate.reasons });
        await io.notifyOwner(`Your edit did not pass the gate: ${gate.reasons.join("; ")}. The draft is still waiting.`);
        return { status: "gate_failed" };
      }
      await io.post(pending.ref, `${text}\n\n${approvedNote()}`);
      store.removePending(id);
      store.addTaught({ question: pending.question, answer: text, taughtAt: now().toISOString() });
      corpus.addDocument({
        id: `taught:${store.taught.length}`, label: "an earlier approved answer", set: "taught",
        sourceLabel: "answers Aaron approved before", body: text, indexExtra: pending.question,
      });
      store.log("edited", { id, asker: pending.asker, question: pending.question, answer: text });
      return { status: "edited" };
    }

    if (decision.action === "reject") {
      await io.post(pending.ref, `${config.owner.name} chose to answer this in the Exchange instead.`);
      store.removePending(id);
      store.log("rejected", { id, asker: pending.asker, question: pending.question });
      return { status: "rejected" };
    }

    return { status: "unknown_action" };
  }

  /** Post the two-hour follow-up on drafts that are still waiting. */
  async function sweepHolding() {
    const cutoff = now().getTime() - config.timing.holdingAfterMinutes * 60_000;
    let posted = 0;
    for (const pending of store.pending.values()) {
      if (pending.followedUp || new Date(pending.createdAt).getTime() > cutoff) continue;
      await io.post(pending.ref, `${config.owner.name} has not been able to review this yet. The answer will come as a post in the Exchange.`);
      store.savePending({ ...pending, followedUp: true });
      store.log("holding_followup", { id: pending.id, asker: pending.asker });
      posted += 1;
    }
    return posted;
  }

  return { handleQuestion, resolveApproval, sweepHolding };
}
