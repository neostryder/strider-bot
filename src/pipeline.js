import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadAttachments } from "./attachments.js";
import { gateReply } from "./gate.js";
import { runHook } from "./hooks.js";
import { fitReply, readFile } from "./longreply.js";
import { inQuietHours } from "./quiet.js";
import { answerFromQuotes, verifyQuotes } from "./quote.js";
import { screenMessage } from "./screen.js";

/**
 * The answering pipeline. `io` supplies two functions:
 *   post(ref, text, file)  posts a message in the thread the question came from, with an optional
 *                          { name, text } document attached
 *   notifyOwner(text)  tells the owner something that needs attention
 *   typing(ref)        optional; shows that a reply is coming and returns a function that stops it
 * `approver.request(pending)` asks the owner to approve a draft.
 *
 * With `approval: "always"` every drafted reply waits for the owner. With `approval: "flagged"` a
 * draft that passes the gate posts at once, and only a held or failed one reaches the owner.
 */
export function createPipeline({ config, corpus, store, io, approver, now = () => new Date(), fetchImpl }) {
  const autonomous = config.approval === "flagged";

  async function handleQuestion({ asker, question, urgent, ref, history = [], attachments = [] }) {
    store.log("question", { asker: asker.name, urgent, length: question.length, files: attachments.length });

    let loaded = null;
    if (attachments.length > 0) {
      try {
        loaded = await loadAttachments(attachments, { config, workDir: join(store.dir, "attachments"), fetchImpl });
      } catch (error) {
        store.log("attachment_refused", { asker: asker.name, reason: error.message, detail: error.detail });
        await io.post(ref, `I could not accept that file: ${error.message}.`);
        if (!autonomous) {
          const detail = error.detail ? ` (${error.detail})` : "";
          await io.notifyOwner(`Strider did not answer ${asker.name}: ${error.message}${detail}`);
        }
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
    // Files and bot messages can carry text the asker did not write, so they are always screened.
    const trusted = !config.screenHumanText && asker.kind === "human" && !loaded;
    const screen = trusted ? { ok: true } : await screenMessage(config, loaded ? `${question}\n${loaded.screenText}` : question);
    if (!screen.ok) {
      store.log("screen_blocked", { asker: asker.name, held: screen.held, reason: screen.reason });
      await io.notifyOwner(`Strider ${screen.held ? "held" : "blocked"} a message from ${asker.name}: ${screen.reason}`);
      return { status: screen.held ? "held" : "blocked" };
    }

    const quoted = loaded || !config.quotes ? null : answerFromQuotes(corpus, question);
    if (quoted && verifyQuotes(corpus, quoted.passages)) {
      const gate = await gateReply(config, quoted.reply, "quote", question);
      if (gate.ok) {
        const reply = fitReply(quoted.reply);
        await io.post(ref, reply.text, reply.file);
        store.log("quote_answer", { asker: asker.name, question, sources: quoted.sources });
        return { status: "answered", route: "quote" };
      }
      // The quoted text is dropped and the question goes on to a draft.
      store.log("quote_gate_failed", { asker: asker.name, reasons: gate.reasons, sources: quoted.sources });
    }

    return startDraft({ asker, question, urgent, ref, history, attachments: loaded?.items ?? [] });
  }

  /** Turn passages the draft hook may read into one list with no overlapping spans. */
  function collect(queries, context) {
    const { passagesPerSearch, passageChars, maxContextChars } = config.limits;
    for (const query of queries) {
      context.searched.push(query);
      for (const hit of corpus.search(query, passagesPerSearch)) {
        const span = corpus.expand(hit.passage, passageChars);
        const overlaps = context.spans.some((s) => s.docId === span.docId && s.start < span.end && span.start < s.end);
        if (overlaps || context.chars + span.text.length > maxContextChars) continue;
        context.spans.push(span);
        context.chars += span.text.length;
      }
    }
  }

  /**
   * Run the draft hook. It may answer with { text }, ask for the question to be left to the owner
   * with { hold }, or ask for more of the corpus with { search: [query, ...] }. It is called again
   * with the passages those searches found, and `final` is true on the last call. The hook never
   * reads files itself, so the corpus is all it can draw from.
   */
  async function draftReply({ asker, question, history, attachments }) {
    const context = { spans: [], chars: 0, searched: [] };
    collect([question], context);
    let state;
    for (let round = 1; round <= config.limits.searchRounds; round += 1) {
      const final = round === config.limits.searchRounds;
      const result = await runHook(config.hooks.draft, {
        question, asker: asker.name, history, attachments, round, final, state,
        searched: context.searched,
        passages: context.spans.map((s) => ({ source: s.label, text: s.text })),
      });
      if (typeof result.hold === "string" && result.hold) return { hold: result.hold };
      const queries = Array.isArray(result.search)
        ? result.search.filter((q) => typeof q === "string" && q.trim()).slice(0, config.limits.searchesPerRound)
        : [];
      if (queries.length === 0 || final) {
        return {
          text: typeof result.text === "string" ? result.text.trim() : "", file: readFile(result.file), rounds: round,
        };
      }
      state = result.state;
      collect(queries, context);
    }
    return { text: "" };
  }

  async function startDraft({ asker, question, urgent, ref, history, attachments }) {
    const quiet = inQuietHours(now(), config.timing);
    const ownerName = config.owner.name;
    if (!autonomous) {
      await io.post(ref, quiet && !urgent
        ? `${ownerName} is offline overnight. I have noted your question, and the answer will come in the morning.`
        : `${ownerName} has been asked about this. I will post the answer here once it is approved.`);
      store.log("holding", { asker: asker.name, quiet, urgent });
    }

    if (!config.hooks.draft) {
      await io.notifyOwner(`${asker.name} asked something with no pre-cleared answer: ${question}`);
      return { status: "holding", route: "none" };
    }

    const stopTyping = autonomous ? io.typing?.(ref) : undefined;
    let drafted;
    let gate;
    try {
      drafted = await draftReply({ asker, question, history, attachments });
      if (drafted.text) gate = await gateReply(config, whole(drafted.text, drafted.file), "draft", question);
    } catch (error) {
      store.log("draft_failed", { asker: asker.name, reason: error.message });
      return giveUp(ref, asker, question, `Drafting failed: ${error.message}`, { status: "draft_failed" });
    } finally {
      stopTyping?.();
    }

    if (drafted.hold) {
      store.log("held_for_owner", { asker: asker.name, question, reason: drafted.hold });
      return handOver(ref, asker, question, `Held for you: ${drafted.hold}`, { status: "handed_over", route: "draft" });
    }
    const draft = drafted.text;
    if (!draft) {
      store.log("draft_empty", { asker: asker.name });
      return giveUp(ref, asker, question, "The draft came back empty.", { status: "draft_failed" });
    }

    if (!gate.ok) {
      store.log("draft_gate_failed", { asker: asker.name, reasons: gate.reasons });
      return handOver(ref, asker, question, `A draft failed the gate and was not posted: ${gate.reasons.join("; ")}`,
        { status: "gate_failed", route: "draft" });
    }

    const reply = fitReply(draft, drafted.file);
    if (autonomous) {
      await io.post(ref, reply.text, reply.file);
      store.log("answered", {
        asker: asker.name, question, answer: whole(draft, drafted.file), rounds: drafted.rounds, file: reply.file?.name,
      });
      return { status: "answered", route: "draft" };
    }

    const pending = {
      id: randomUUID(), ref, asker: asker.name, question, draft: reply.text, document: reply.file, urgent, quiet,
      files: attachments.map((item) => item.name),
      createdAt: now().toISOString(), followedUp: false,
    };
    store.savePending(pending);
    store.log("draft_created", { id: pending.id, asker: asker.name, urgent, quiet });
    await approver.request(pending);
    return { status: "pending", id: pending.id };
  }

  /** Everything a reply would disclose, for the gate and the log. */
  function whole(text, file) {
    return file ? `${text}\n\n${file.text}` : text;
  }

  /** The question is left to the owner: say so to the asker and pass it on. */
  async function handOver(ref, asker, question, why, result) {
    await io.post(ref, `That one is for ${config.owner.name} to answer. I have passed your question on.`);
    const link = ref?.url ? `\n${ref.url}` : "";
    await io.notifyOwner(`${why}\nQuestion from ${asker.name}: ${question}${link}`);
    return result;
  }

  /** Nothing is waiting for approval, so say where the answer will come from instead. */
  async function giveUp(ref, asker, question, why, result) {
    await io.post(ref, `I could not put an answer together this time. I have passed your question to ${config.owner.name}.`);
    await io.notifyOwner(`${why}\nQuestion from ${asker.name}: ${question}`);
    return result;
  }

  async function resolveApproval(id, decision) {
    const pending = store.pending.get(id);
    if (!pending) return { status: "unknown" };

    if (decision.action === "approve") {
      await io.post(pending.ref, pending.draft, pending.document);
      store.removePending(id);
      await clearPage(pending);
      store.log("approved", { id, asker: pending.asker, question: pending.question, answer: pending.draft });
      return { status: "approved" };
    }

    if (decision.action === "edit") {
      const text = String(decision.text ?? "").trim();
      if (!text) return { status: "empty_edit" };
      const gate = await gateReply(config, text, "edit", pending.question);
      if (!gate.ok) {
        store.log("edit_gate_failed", { id, reasons: gate.reasons });
        await io.notifyOwner(`Your edit did not pass the gate: ${gate.reasons.join("; ")}. The draft is still waiting.`);
        return { status: "gate_failed" };
      }
      const reply = fitReply(text);
      await io.post(pending.ref, reply.text, reply.file);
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
