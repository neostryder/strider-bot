# Strider

Strider is a Discord bot that answers questions in one channel, drawing on a cleared set of markdown documents. Every answer passes a gate check before it posts. By default, drafted answers also wait for the owner's approval; with `"approval": "flagged"`, a draft that passes the gate posts at once. The bot runs on the owner's own machine and goes offline whenever that machine is off.

Requirements: Node 22 or later and discord.js 14, with no other runtime dependencies. MIT license.

## How a question is handled

These steps apply in both approval modes:

- Strider acts only on an @mention or a reply to one of its messages, in the configured channel, from a user id on the allow-list. It ignores everyone else. An allow-listed bot gets at most four turns in a thread until a person speaks.
- Each asker gets six questions per hour, up to 1500 characters each. The last five messages go along as context and count as untrusted data.
- The screen hook checks the question first, together with the file names, file text, and image text of any attachments. If the hook fails, the message is held unanswered. With `"screenHumanText": false`, Strider skips the hook for a message typed by an allow-listed person with no attachments. Bot messages and messages with attachments are always screened.
- When a question without attachments matches cleared passages closely enough, code builds the reply from verbatim passages with their sources and checks each quote against the source text. No model writes this reply. If it fails the gate, Strider drops it and sends the question to a draft. With `"quotes": false`, Strider never uses this reply and every question goes to the draft hook.
- Otherwise Strider asks the draft hook for an answer from the matching passages. The hook can ask for more searches before it answers. Strider then runs the gate hook on the draft.
- The owner can DM the bot `pause` and `resume`, or ask for `status`. A `PAUSED` file in the state folder stops all answers.
- At 21:00 local time Strider passes a digest of counts to the optional digest hook. The digest covers everything since the previous one, including answers posted without review and questions passed to the owner, and is skipped when no questions came in. It does not quote blocked messages.

### With `"approval": "always"` (default)

- Strider posts a short holding message while the draft is prepared. The owner gets the draft in a DM with buttons to approve, edit, or reject it. The DM also shows the attached file names and a link to the message. The draft posts only after the owner approves it. An edited answer passes the gate first and is remembered, so the same question gets it instantly next time, unless it has an attachment.
- If drafting fails or comes back empty, or if the draft fails the gate, Strider tells the channel that no answer could be put together and that the question was passed to the owner, and it sends the owner the question and the reason.
- Quiet hours run from 22:00 to 07:00 at the configured UTC offset. A question in that window gets a note that the owner is offline overnight. A question starting with the urgent marker (default `URGENT:`) skips that wait.
- The optional approve hook pages the owner when a draft has waited 15 minutes, or at once for an urgent question. A normal question is not paged during quiet hours. The owner gets at most 6 pages in any 24 hours.
- If a draft has no decision after 120 minutes, Strider posts that the answer will come another way.

### With `"approval": "flagged"`

- This mode requires the `draft` hook. Strider shows the typing indicator while it works, and a draft that passes the gate posts at once with no holding message and no approval.
- Strider messages the owner only when a reply is held, because the draft hook asked for it or the gate failed, or when drafting fails. The channel is then told that the owner will answer and that the question was passed on.
- Quiet hours, paging, and the 120 minute follow-up do not apply.

## Long answers

A reply is always one Discord message. For a longer answer, the draft hook can return a document to attach, as `"file": {"name": "something.md", "text": "..."}` beside `"text"`. The gate hook reads the reply and the document together, and in "always" approval mode the owner's DM shows the document too.

If a reply is too long for one message and has no document, Strider posts its opening paragraph, then the line "The full answer is in the attached file.", and attaches the whole reply as `answer.md`. A file name that is not a plain `.md` name is replaced by `answer.md`, and a document over 200,000 characters is dropped.

## Attachments

A question can carry up to 4 attachments of up to 8,000,000 bytes each. A mention with only an attachment counts as a question. A question with an attachment always goes to a draft and never gets the instant quote reply.

Strider fetches only https links on `cdn.discordapp.com` or `media.discordapp.net`. It refuses redirects and enforces the size limit during the download.

Text files are read as UTF-8, up to 20,000 characters each. A file containing a NUL byte is refused.

Images are identified by their first bytes, regardless of the file name. They need the optional `ocr` hook, which reads any text in the image so the screen hook can check it. Without an `ocr` hook, images are refused. Downloaded images are deleted after the question is handled.

When a file is refused, the channel gets a short fixed message without the detail. With `"approval": "always"`, the owner gets the detail; with `"flagged"`, a refused file does not message the owner.

## Hooks

A hook is a command that reads one JSON object on stdin and prints one JSON object on stdout. A nonzero exit, a timeout, or output that is not an object fails closed. Hooks never receive the bot token, which Strider removes from the environment after reading it.

- `screen` (required): input `{"content"}`, output `{"flagged": bool, "reason"}`.
- `gate` (required): input `{"text", "kind", "question"}`, output `{"ok": bool, "reasons": []}`.
- `draft` (required with `"approval": "flagged"`, otherwise optional): writes the answer, and can be called several times for one question. See [The draft hook](#the-draft-hook). Without this hook, the owner only hears that a question has no pre-cleared answer.
- `ocr` (optional): input `{"path"}`, output `{"text"}`.
- `approve` (optional, used only with `"approval": "always"`): input `{"id","asker","urgent","reason"}`, where `reason` is `"urgent"`, `"unanswered"`, or `"resolved"`. Strider calls it again with `"resolved"` once a paged draft is approved, edited, or rejected, so the hook can clear the page.
- `digest` (optional): receives the digest counts.

`examples/stub-hook.mjs` passes everything and is only for trying Strider out. Replace it with working screen and gate hooks before letting other people ask.

### The draft hook

Strider calls the draft hook in a loop, up to `searchRounds` times per question. The input is:

```
{"question","asker","history","attachments","round","final","state","searched","passages":[{"source","text"}]}
```

- `attachments` is a list of `{"kind":"text","name","text"}` or `{"kind":"image","name","path"}`.
- `final` is true on the last round.
- `state` is the value the hook returned with its previous search, unchanged.
- `searched` lists the queries already run.

The hook prints one of these:

- `{"text"}`: the drafted answer. An optional `"file": {"name", "text"}` beside it is attached to the reply as a document.
- `{"hold": "reason"}`: a request to hold the reply for the owner.
- `{"search": ["query", ...], "state": anything}`: a request for more passages. Strider searches the corpus, adds the passages it finds with their surrounding text, and calls the hook again with them.

## Discord setup

1. In the Discord developer portal, turn on the Message Content intent, which is required, and keep Public Bot off.
2. Give the bot these permissions on the one configured channel only: View Channel, Send Messages, Send Messages in Threads, Create Public Threads, Embed Links, Attach Files, Add Reactions, and Read Message History. It needs no server-wide permissions.
3. Check the bot's roles after adding it to the server. Some servers give new bots a shared role automatically, and such a role can let the bot see private channels.

## Configuration

Copy `config.example.json` to `config.json` (git-ignored). Fill in the channel id, the allow-list (exactly one entry has `owner: true`), the hooks, and the corpus folders.

A corpus set loads only when it has `"cleared": true`. Add `"indexLabels": true` to a set to make each document's file path searchable along with its text. Strider builds the search index on the first question, so large document sets stay fast.

These top-level keys are optional:

| Key | Default | Effect |
| --- | --- | --- |
| `approval` | `"always"` | `"always"` holds every drafted reply for the owner. `"flagged"` posts a draft that passes the gate at once and requires `hooks.draft`. |
| `quotes` | `true` | When false, the instant verbatim quote reply is never used and every question goes to the draft hook. |
| `screenHumanText` | `true` | When false, the screen hook is skipped for a message typed by an allow-listed person with no attachments. |

These keys under `limits` are optional:

| Key | Default | Limit |
| --- | --- | --- |
| `maxPagesPerDay` | 6 | Pages to the owner in any 24 hours |
| `maxAttachments` | 4 | Attachments per message |
| `maxAttachmentBytes` | 8000000 | Bytes per attachment |
| `maxAttachmentChars` | 20000 | Characters read from each text file |
| `searchRounds` | 3 | Draft hook calls per question |
| `searchesPerRound` | 6 | Searches in each round |
| `passagesPerSearch` | 8 | Passages from each search |
| `passageChars` | 1600 | Characters in each passage, including its neighbors |
| `maxContextChars` | 60000 | Total characters of passage text for one question |

## Running it

1. Finish the Discord setup and write `config.json`.
2. Put the bot token in the `DISCORD_TOKEN` environment variable, never in the config file.
3. Run `pnpm install`, then `pnpm start`.

The git-ignored `state` folder holds the events log and pending drafts, along with answers the owner has taught.

## Installing on Windows

Run the installer from the repository in PowerShell 7:

```powershell
pwsh install/install.ps1
```

It copies the app to `%LOCALAPPDATA%\Strider\app`, installs production dependencies with pnpm, and writes a `VERSION` file with the commit. Use `-DataDir` to override the location. Add `-RegisterTask` to create a scheduled task named Strider that starts at sign-in with no window. Run the installer again to update in place; it stops and restarts a running task.

The installed launcher, `install/run-strider.ps1`, reads `launch.json` in the data folder:

- `config`: the path of `config.json`.
- `tokenCommand`: a command, written as a list of strings, that prints the bot token.
- `refreshCommand` (optional): A command that brings the corpus folders up to date. The command runs while the bot is running, on the schedule set by `refreshAt` or `refreshHours`. When it succeeds, the bot reloads the documents on its own within about a minute, with no restart. Only the very first start, before any refresh has ever succeeded, waits for the command to finish before the bot connects.
- `refreshAt`: Optional local time of day, such as `"05:00"`, at which the documents are refreshed once a day. When the launcher starts, it refreshes right away only if that time has passed since the last successful refresh. A failed refresh is tried again after an hour.
- `refreshHours` (default 24): Number of hours between refreshes, used when `refreshAt` is not set. With this setting, the launcher also refreshes once after it starts. A failed refresh is tried again after an hour.

The launcher restarts the bot after a crash with a growing delay and keeps logs in the data folder's `logs` folder.

## Tests

`pnpm test` runs 75 tests with Node's built-in test runner.
