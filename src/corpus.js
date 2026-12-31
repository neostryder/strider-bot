import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const STOP = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had", "her", "was", "one", "our", "out",
  "has", "his", "how", "its", "may", "new", "now", "old", "see", "two", "way", "who", "did", "get", "she", "use",
  "that", "this", "with", "have", "from", "they", "will", "what", "when", "your", "about", "which", "their",
  "there", "would", "could", "should", "into", "than", "then", "them", "were", "been", "does", "also", "just",
]);

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? []).filter((word) => !STOP.has(word));
}

function stripFrontMatter(text) {
  if (!text.startsWith("---")) return text;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return text;
  const after = text.indexOf("\n", end + 4);
  return after === -1 ? "" : text.slice(after + 1);
}

/** Split a document into blocks that are exact substrings of its body. */
export function splitPassages(body) {
  const passages = [];
  for (const block of body.split(/\n{2,}/)) {
    const text = block.trim();
    if (text.length < 40) continue;
    if (/^#{1,6}\s/.test(text) && !text.includes("\n")) continue;
    passages.push(text);
  }
  return passages;
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) files.push(...walk(full));
    else if (name.toLowerCase().endsWith(".md")) files.push(full);
  }
  return files;
}

export class Corpus {
  constructor() {
    this.docs = new Map();
    this.passages = [];
    this.postings = null;
    this.avgLen = 0;
  }

  addDocument({ id, label, set, sourceLabel, body, indexExtra = "" }) {
    this.docs.set(id, { id, label, set, sourceLabel, body });
    let cursor = 0;
    let previous = null;
    for (const text of splitPassages(body)) {
      const start = body.indexOf(text, cursor);
      cursor = start + text.length;
      const passage = { docId: id, label, set, sourceLabel, text, start, indexExtra, previous, next: null };
      if (previous) previous.next = passage;
      previous = passage;
      this.passages.push(passage);
    }
    this.postings = null;
  }

  /** Takes over the documents of another collection, so every part of the program holding this object sees the new documents. */
  replaceWith(other) {
    this.docs = other.docs;
    this.passages = other.passages;
    this.postings = null;
    this.avgLen = 0;
  }

  addDocumentsFromDirectory(set) {
    for (const file of walk(set.path)) {
      const raw = readFileSync(file, "utf8");
      const label = relative(set.path, file).split(sep).join("/");
      this.addDocument({
        id: `${set.name}:${label}`, label, set: set.name, sourceLabel: set.sourceLabel ?? set.name, body: stripFrontMatter(raw),
        indexExtra: set.indexLabels ? label.replace(/[/._-]+/g, " ") : "",
      });
    }
  }

  /** Build the inverted index once, on the first search after documents were added. */
  build() {
    if (this.postings) return;
    this.postings = new Map();
    let total = 0;
    this.lengths = new Uint32Array(this.passages.length);
    for (let i = 0; i < this.passages.length; i += 1) {
      const passage = this.passages[i];
      const tokens = tokenize(`${passage.text} ${passage.indexExtra}`);
      this.lengths[i] = tokens.length;
      total += tokens.length;
      const counts = new Map();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      for (const [token, tf] of counts) {
        let list = this.postings.get(token);
        if (!list) this.postings.set(token, (list = []));
        list.push(i, tf);
      }
    }
    this.avgLen = this.passages.length ? total / this.passages.length : 0;
  }

  /** BM25 search. Each hit reports how many distinct query terms it covers. */
  search(question, limit = 5) {
    const terms = [...new Set(tokenize(question))];
    if (terms.length === 0 || this.passages.length === 0) return [];
    this.build();
    const n = this.passages.length;
    const k1 = 1.5;
    const b = 0.75;
    const scores = new Map();
    for (const term of terms) {
      const list = this.postings.get(term);
      if (!list) continue;
      const df = list.length / 2;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      for (let j = 0; j < list.length; j += 2) {
        const index = list[j];
        const tf = list[j + 1];
        let entry = scores.get(index);
        if (!entry) scores.set(index, (entry = { score: 0, matched: 0 }));
        entry.matched += 1;
        entry.score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * this.lengths[index]) / (this.avgLen || 1))));
      }
    }
    const hits = [...scores].map(([index, { score, matched }]) => ({
      index, passage: this.passages[index], score, matched, coverage: matched / terms.length,
    }));
    hits.sort((a, b2) => b2.score - a.score || a.index - b2.index);
    return hits.slice(0, limit);
  }

  /**
   * The passage with its neighbors from the same document, up to about `maxChars`, as one exact span
   * of the body. Returns the span's offsets so callers can drop overlapping results.
   */
  expand(passage, maxChars) {
    const doc = this.docs.get(passage.docId);
    let first = passage;
    let last = passage;
    const size = () => last.start + last.text.length - first.start;
    for (;;) {
      const grewAfter = last.next && size() + last.next.text.length <= maxChars;
      if (grewAfter) last = last.next;
      const grewBefore = first.previous && size() + first.previous.text.length <= maxChars;
      if (grewBefore) first = first.previous;
      if (!grewAfter && !grewBefore) break;
    }
    const start = first.start;
    const end = last.start + last.text.length;
    return { docId: passage.docId, label: passage.label, start, end, text: doc.body.slice(start, end) };
  }

  contains(docId, text) {
    const doc = this.docs.get(docId);
    return Boolean(doc) && doc.body.includes(text);
  }
}

export function loadCorpus(sets) {
  const corpus = new Corpus();
  for (const set of sets) {
    if (set.cleared !== true) continue;
    corpus.addDocumentsFromDirectory(set);
  }
  return corpus;
}
