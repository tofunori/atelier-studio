// ESSAI TEMPORAIRE : faux agent, une réponse courte après quelques secondes.
const rl = require("readline").createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const zz = (ms) => new Promise((r) => setTimeout(r, ms));
const sid = "0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000", texte = "Le calcul est refait : la pente reste nette.";
async function tour() {
  out({ type: "system", subtype: "init", session_id: sid, model: "claude-sonnet-5-6", tools: [], cwd: process.cwd() });
  out({ type: "stream_event", session_id: sid, event: { type: "message_start", message: {} } });
  await zz(5000);
  out({ type: "assistant", session_id: sid, message: { role: "assistant", content: [{ type: "text", text: texte }] } });
  out({ type: "result", subtype: "success", is_error: false, result: texte, session_id: sid, usage: { input_tokens: 9, output_tokens: 9 }, num_turns: 1 });
}
rl.on("line", (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.type === "control_request") return out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
  if (m.type === "user") void tour();
});
rl.on("close", () => setTimeout(() => process.exit(0), 200));
