// A stand-in hook for trying Strider out. It passes every message and gate check and drafts a placeholder.
// Replace it with real hooks before pointing Strider at people: the screen hook is the only thing
// standing between an injection attempt and the draft step, and the gate hook is the only thing
// standing between a draft and the channel.
//
// A hook reads one JSON object on stdin and prints one JSON object on stdout. Exit nonzero to fail
// closed: Strider then holds the message or the reply.
const kind = process.argv[2];
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  if (kind === "screen") console.log(JSON.stringify({ flagged: false }));
  else if (kind === "gate") console.log(JSON.stringify({ ok: true, reasons: [] }));
  else if (kind === "draft") console.log(JSON.stringify({ text: `Placeholder draft for: ${payload.question}` }));
  else process.exit(2);
});
