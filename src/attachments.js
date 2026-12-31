import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runHook } from "./hooks.js";

const ALLOWED_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const TEXT_EXTENSIONS = new Set([
  "txt", "md", "log", "json", "jsonl", "yaml", "yml", "toml", "ini", "csv", "tsv", "xml", "html", "css",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "sh", "ps1", "diff", "patch",
]);
const IMAGE_SIGNATURES = [
  { ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: "gif", test: (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString("latin1")) },
  { ext: "webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

/** `message` is safe to post in the channel. `detail` is for the owner and the log only. */
export class AttachmentError extends Error {
  constructor(message, detail = "") {
    super(message);
    this.detail = detail;
  }
}

function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** A filename is untrusted text: keep it short and on one line before it is shown or screened. */
export function cleanName(name) {
  return String(name ?? "file").replace(/[^\x20-\x7e]/g, "_").replace(/\s+/g, " ").trim().slice(0, 100) || "file";
}

function kindOf(item) {
  const type = String(item.contentType ?? "").toLowerCase();
  const ext = extensionOf(cleanName(item.name));
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext) && (!type || type.startsWith("image/"))) return "image";
  if (TEXT_EXTENSIONS.has(ext) || type.startsWith("text/")) return "text";
  return null;
}

async function download(url, maxBytes, fetchImpl) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new AttachmentError("the link is not valid");
  }
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname) || parsed.port) {
    throw new AttachmentError("the link is not a Discord file link");
  }
  const response = await fetchImpl(parsed, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new AttachmentError(`the download failed with status ${response.status}`);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) throw new AttachmentError("the file is too large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch the attachments of one message. Returns { items, screenText, cleanup }.
 * A text file becomes { kind: "text", name, text }. An image is written to a temporary folder and
 * becomes { kind: "image", name, path }, after the ocr hook has read its text so it can be screened.
 * Anything that cannot be checked throws AttachmentError, and the caller must leave the question unanswered.
 */
export async function loadAttachments(list, { config, workDir, fetchImpl = fetch }) {
  const limits = config.limits;
  if (list.length > limits.maxAttachments) throw new AttachmentError("there are too many files");

  const folder = join(resolve(workDir), randomUUID());
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  const items = [];
  const screenParts = [];

  try {
    for (const [index, entry] of list.entries()) {
      const name = cleanName(entry.name);
      const kind = kindOf(entry);
      if (!kind) throw new AttachmentError("that file type is not supported", name);
      if (kind === "image" && !config.hooks.ocr) throw new AttachmentError("images are not supported", name);
      if (Number(entry.size) > limits.maxAttachmentBytes) throw new AttachmentError("the file is too large", name);

      const bytes = await download(entry.url, limits.maxAttachmentBytes, fetchImpl);
      screenParts.push(`File name: ${name}`);

      if (kind === "text") {
        if (bytes.includes(0)) throw new AttachmentError("that is not a text file", name);
        const text = bytes.toString("utf8");
        if (text.length > limits.maxAttachmentChars) throw new AttachmentError("the file has too much text", name);
        items.push({ kind, name, text });
        screenParts.push(text);
        continue;
      }

      const signature = IMAGE_SIGNATURES.find((candidate) => candidate.test(bytes));
      if (!signature) throw new AttachmentError("that is not an image", name);
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `image-${index + 1}.${signature.ext}`);
      writeFileSync(path, bytes);
      const seen = await runHook(config.hooks.ocr, { path });
      if (typeof seen.text !== "string") throw new AttachmentError("the image could not be checked", name);
      items.push({ kind, name, path });
      screenParts.push(seen.text.slice(0, limits.maxAttachmentChars));
    }
  } catch (error) {
    cleanup();
    if (error instanceof AttachmentError) throw error;
    throw new AttachmentError("the file could not be checked", error.message);
  }

  return { items, screenText: screenParts.join("\n"), cleanup };
}
