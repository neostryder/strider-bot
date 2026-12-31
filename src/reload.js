import { statSync } from "node:fs";

function modified(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Returns a check that loads the documents again after the file at `stampPath` changes, which whatever
 * rebuilds the documents touches when it finishes. A failed load keeps the documents already held.
 */
export function watchCorpus({ stampPath, corpus, load, log }) {
  let loaded = stampPath ? modified(stampPath) : null;
  return function check() {
    if (!stampPath) return false;
    const stamp = modified(stampPath);
    if (stamp === null || stamp === loaded) return false;
    try {
      corpus.replaceWith(load());
    } catch (error) {
      log("corpus_reload_failed", { reason: error.message });
      return false;
    }
    loaded = stamp;
    log("corpus_reloaded", { documents: corpus.docs.size });
    return true;
  };
}
