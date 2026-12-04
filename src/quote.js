const DEFAULTS = { maxPassages: 3, maxChars: 1500, minCoverage: 0.6, minMatched: 2 };

function quoteBlock(text) {
  return text.split("\n").map((line) => `> ${line}`).join("\n");
}

/**
 * Build a reply that holds only exact quotes from the cleared corpus, plus their sources.
 * The model writes none of it. Returns null when nothing matches well enough, so the caller
 * falls back to the draft path.
 */
export function answerFromQuotes(corpus, question, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const hits = corpus.search(question, 8).filter((hit) => hit.coverage >= opts.minCoverage && hit.matched >= opts.minMatched);
  const chosen = [];
  const seen = new Set();
  let length = 0;
  for (const hit of hits) {
    if (chosen.length >= opts.maxPassages) break;
    if (seen.has(hit.passage.text)) continue;
    if (!corpus.contains(hit.passage.docId, hit.passage.text)) continue;
    const block = quoteBlock(hit.passage.text);
    if (length + block.length + 40 > opts.maxChars) continue;
    chosen.push(hit.passage);
    seen.add(hit.passage.text);
    length += block.length + 2;
  }
  if (chosen.length === 0) return null;
  const sources = [...new Set(chosen.map((p) => p.label))];
  const sourceLabel = [...new Set(chosen.map((p) => p.sourceLabel))].join(", ");
  const reply = `From ${sourceLabel}:\n${chosen.map((p) => quoteBlock(p.text)).join("\n\n")}\n\nSource: ${sources.join(", ")}`;
  return { reply, passages: chosen, sources };
}

/** Belt and braces: confirm every quoted passage is still an exact span of its source. */
export function verifyQuotes(corpus, passages) {
  return passages.every((passage) => corpus.contains(passage.docId, passage.text));
}
