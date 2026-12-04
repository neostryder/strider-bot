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
    this.df = new Map();
    this.avgLen = 0;
  }

  addDocument({ id, label, set, sourceLabel, body, indexExtra = "" }) {
    this.docs.set(id, { id, label, set, sourceLabel, body });
    for (const text of splitPassages(body)) {
      this.passages.push({ docId: id, label, set, sourceLabel, text, tokens: tokenize(`${text} ${indexExtra}`) });
    }
    this.finish();
  }

  addDocumentsFromDirectory(set) {
    for (const file of walk(set.path)) {
      const raw = readFileSync(file, "utf8");
      const label = relative(set.path, file).split(sep).join("/");
      this.addDocument({ id: `${set.name}:${label}`, label, set: set.name, sourceLabel: set.sourceLabel ?? set.name, body: stripFrontMatter(raw) });
    }
  }

  finish() {
    this.df = new Map();
    let total = 0;
    for (const passage of this.passages) {
      total += passage.tokens.length;
      for (const token of new Set(passage.tokens)) this.df.set(token, (this.df.get(token) ?? 0) + 1);
    }
    this.avgLen = this.passages.length ? total / this.passages.length : 0;
  }

  /** BM25 search. Each hit reports how many distinct query terms it covers. */
  search(question, limit = 5) {
    const terms = [...new Set(tokenize(question))];
    if (terms.length === 0 || this.passages.length === 0) return [];
    const n = this.passages.length;
    const k1 = 1.5;
    const b = 0.75;
    const hits = [];
    for (const passage of this.passages) {
      const counts = new Map();
      for (const token of passage.tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      let score = 0;
      let matched = 0;
      for (const term of terms) {
        const tf = counts.get(term);
        if (!tf) continue;
        matched += 1;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * passage.tokens.length) / (this.avgLen || 1))));
      }
      if (matched > 0) hits.push({ passage, score, matched, coverage: matched / terms.length });
    }
    hits.sort((a, b2) => b2.score - a.score);
    return hits.slice(0, limit);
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
