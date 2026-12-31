import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadAttachments } from "./attachments.js";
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
export function createPipeline({ config, corpus, store, io, approver, now = () => new Date(), fetchImpl }) {
  const approvedNote = () => `Draft approved by ${config.owner.name}.`;

  async function handleQuestion({ asker, question, urgent, ref, history = [], attachments = [] }) {
    store.log("question", { asker: asker.name, urgent, length: question.length, files: attachments.length });

    let loaded = null;
    if (attachments.length > 0) {
      try {
        loaded = await loadAttachments(attachments, { config, workDir: join(store.dir, "attachments"), fetchImpl });
      } catch (error) {
        store.log("attachment_refused", { asker: asker.name, reason: error.message, detail: error.detail });
        await io.post(ref, `I could not accept that file: ${error.message}.`);
        const detail = error.detail ? ` (${error.detail})` : "";
        await io.notifyOwner(`Strider did not answer ${asker.name}: ${error.message}${detail}`);
        return { status: "attachment_refused" };
      }
    }
    try {
      return await answer({ asker, question, urgent, ref, history, loaded });
    } finally {
      loaded?.cleanup();
    }
  }

  async function answer({ asker, question, urgent, ref, history, loaded }) {
    const screen = await screenMessage(config, loaded ? `${question}\n${loaded.screenText}` : question);
    if (!screen.ok) {
      store.log("screen_blocked", { asker: asker.name, held: screen.held, reason: screen.reason });
      await io.notifyOwner(`Strider ${screen.held ? "held" : "blocked"} a message from ${asker.name}: ${screen.reason}`);
      return { status: screen.held ? "held" : "blocked" };
    }

    const quoted = loaded ? null : answerFromQuotes(corpus, question);
    if (quoted && verifyQuotes(corpus, quoted.passages)) {
      const gate = await gateReply(config, quoted.reply, "quote");
      if (gate.ok) {
        await io.post(ref, quoted.reply);
        store.log("quote_answer", { asker: asker.name, question, sources: quoted.sources });
        return { status: "answered", route: "quote" };
      }
      // The quoted text is dropped. The question goes on to a draft that needs approval.
      store.log("quote_gate_failed", { asker: asker.name, reasons: gate.reasons, sources: quoted.sources });
    }

    return startDraft({ asker, question, urgent, ref, history, attachments: loaded?.items ?? [] });
  }

  async function startDraft({ asker, question, urgent, ref, history, attachments }) {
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
      const result = await runHook(config.hooks.draft, { question, passages: hits, history, attachments });
      draft = typeof result.text === "string" ? result.text.trim() : "";
    } catch (error) {
      store.log("draft_failed", { asker: asker.name, reason: error.message });
      return giveUp(ref, asker, question, `Drafting failed: ${error.message}`, { status: "draft_failed" });
    }
    if (!draft) {
      store.log("draft_empty", { asker: asker.name });
      return giveUp(ref, asker, question, "The draft came back empty.", { status: "draft_failed" });
    }

    const gate = await gateReply(config, draft, "draft");
    if (!gate.ok) {
      store.log("draft_gate_failed", { asker: asker.name, reasons: gate.reasons });
      return giveUp(ref, asker, question, `A draft failed the gate and was not offered for approval: ${gate.reasons.join("; ")}`,
        { status: "gate_failed", route: "draft" });
    }

    const pending = {
      id: randomUUID(), ref, asker: asker.name, question, draft, urgent, quiet,
      files: attachments.map((item) => item.name),
      createdAt: now().toISOString(), followedUp: false,
    };
    store.savePending(pending);
    store.log("draft_created", { id: pending.id, asker: asker.name, urgent, quiet });
    await approver.request(pending);
    return { status: "pending", id: pending.id };
  }

  /** Nothing is waiting for approval, so say where the answer will come from instead. */
  async function giveUp(ref, asker, question, why, result) {
    await io.post(ref, `I could not prepare an answer to this one. ${config.owner.name} has your question and will answer it in the Exchange.`);
    await io.notifyOwner(`${why}\nQuestion from ${asker.name}: ${question}`);
    return result;
  }

  async function resolveApproval(id, decision) {
    const pending = store.pending.get(id);
    if (!pending) return { status: "unknown" };

    if (decision.action === "approve") {
      await io.post(pending.ref, `${pending.draft}\n\n${approvedNote()}`);
      store.removePending(id);
      await clearPage(pending);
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
      await clearPage(pending);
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
      await clearPage(pending);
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

  /**
   * Page the owner about drafts that are still waiting. A normal question waits out quiet hours,
   * but an urgent one does not. A daily cap limits the pages a flood of questions can cause.
   */
  async function escalate() {
    if (!config.hooks.approve) return 0;
    const at = now();
    const cutoff = at.getTime() - config.timing.approvalEscalateMinutes * 60_000;
    let used = store.events().filter((event) => event.type === "escalated"
      && new Date(event.ts).getTime() > at.getTime() - 86_400_000).length;
    let sent = 0;
    for (const pending of store.pending.values()) {
      if (pending.escalated) continue;
      const waiting = new Date(pending.createdAt).getTime() <= cutoff;
      if (!pending.urgent && (!waiting || inQuietHours(at, config.timing))) continue;
      if (used >= config.limits.maxPagesPerDay) break;
      try {
        await runHook(config.hooks.approve, {
          id: pending.id, asker: pending.asker, urgent: pending.urgent,
          reason: pending.urgent ? "urgent" : "unanswered",
        });
        store.savePending({ ...pending, escalated: true });
        store.log("escalated", { id: pending.id, urgent: pending.urgent });
        used += 1;
        sent += 1;
      } catch (error) {
        store.log("escalate_failed", { id: pending.id, reason: error.message });
      }
    }
    return sent;
  }

  /** Clear the page for a draft that has now been answered. */
  async function clearPage(pending) {
    if (!pending.escalated || !config.hooks.approve) return;
    try {
      await runHook(config.hooks.approve, { id: pending.id, asker: pending.asker, urgent: false, reason: "resolved" });
    } catch (error) {
      store.log("escalate_clear_failed", { id: pending.id, reason: error.message });
    }
  }

  return { handleQuestion, resolveApproval, sweepHolding, escalate };
}
