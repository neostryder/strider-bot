import { splitMessage } from "./schedule.js";

export const ATTACH_NAME = "answer.md";
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.md$/;
const MAX_FILE_CHARS = 200_000;

/** The document a draft hook asked to attach, or null when it is missing or unusable. */
export function readFile(value) {
  if (!value || typeof value.text !== "string" || !value.text.trim() || value.text.length > MAX_FILE_CHARS) return null;
  return { name: FILE_NAME.test(value.name ?? "") ? value.name : ATTACH_NAME, text: value.text };
}

/**
 * Keep a reply to one Discord message. A longer one without a document of its own becomes its
 * opening paragraph plus the whole reply as a markdown file.
 */
export function fitReply(text, file = null) {
  if (splitMessage(text).length <= 1) return { text, file };
  const opening = splitMessage(text.split(/\n{2,}/)[0], 600)[0];
  const whole = file ? { name: file.name, text: `${text}\n\n${file.text}` } : { name: ATTACH_NAME, text };
  return { text: `${opening}\n\nThe full answer is in the attached file.`, file: whole };
}
