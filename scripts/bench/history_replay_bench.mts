#!/usr/bin/env node
// CPU only, synthetic data: no app, provider, disk history or DOM.
// node scripts/bench/history_replay_bench.mts
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../src/lib/harnessEvents.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm",
});
const code = outputFiles[0].text;
const { materializeHarnessHistory, reduceHarnessEvent, reduceHarnessEvents } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const sequential = (events) => events.reduce(reduceHarnessEvent, []);
function fixture(n: number, tools: boolean) {
  return Array.from({ length: n }, (_, i) => {
    const width = tools ? 4 : 3;
    const turn = Math.floor(i / width);
    const meta = { schemaVersion: 1, eventId: `e${i}`, threadId: "synthetic", turnId: `t${turn}`, sequence: i + 1, durable: true, origin: "provider", provider: "codex", ts: i };
    const position = i % width;
    return position === 0 ? { kind: "user", text: "Question", ts: i, meta }
      : tools && position === 1 ? { kind: "tool_update", id: "reused-tool", name: "read", status: "completed", output: "ok", ts: i, meta }
      : position === width - 2 ? { kind: "text", text: "Réponse synthétique.", ts: i, meta }
      : { kind: "done", ok: true, result: "", ts: i, meta };
  });
}
function measure(fn, events: ReturnType<typeof fixture>) {
  const samples = [];
  let result;
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    result = fn(events);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return { result, medianMs: samples[2] };
}
for (const tools of [false, true]) {
  materializeHarnessHistory(fixture(300, tools));
  sequential(fixture(300, tools));
  for (const events of [1000, 4000, 12000]) {
    const trace = fixture(events, tools);
    const before = measure(sequential, trace);
    const after = measure(materializeHarnessHistory, trace);
    assert.deepEqual(after.result, before.result);
    if (events === 12000 && process.argv.includes("--check")) {
      assert.ok(after.medianMs < before.medianMs, "indexed replay should beat sequential replay");
      assert.ok(global.gc, "run with --expose-gc");
      global.gc();
      const baseline = process.memoryUsage().heapUsed;
      for (let pass = 0; pass < 20; pass++) materializeHarnessHistory(trace);
      global.gc();
      const retained = process.memoryUsage().heapUsed - baseline;
      console.log(JSON.stringify({ tools, retained }));
      assert.ok(retained < 8 * 1024 * 1024, "replay retained over 8 MiB");
    }
    console.log(JSON.stringify({ events, tools, sequentialMs: +before.medianMs.toFixed(2), indexedMs: +after.medianMs.toFixed(2), speedup: +(before.medianMs / after.medianMs).toFixed(1) }));
  }
}

// Un fil déjà long continue de recevoir des lots. Chaque liste intermédiaire
// peut être remplacée, et les compteurs d'identités doivent partir avec elle.
const chunks = Array.from({ length: 96 }, (_, frame) => Array.from({ length: 4 }, (_, part) => {
  const i = 12_000 + frame * 4 + part;
  return { kind: "delta", text: ` ${i}`, ts: i, meta: {
    schemaVersion: 1, eventId: `e${i}`, threadId: "synthetic", turnId: `live-${frame % 2}`,
    sequence: i + 1, durable: false, origin: "provider", provider: "codex", ts: i,
  } };
}));
const history = fixture(12_000, true);
const stream = rows => chunks.reduce(reduceHarnessEvents, rows);
const serial = measure(rows => chunks.flat().reduce(reduceHarnessEvent, rows), history);
const batched = measure(stream, history);
assert.deepEqual(batched.result, serial.result);
console.log(JSON.stringify({ liveBatches: chunks.length, serialMs: serial.medianMs, batchedMs: batched.medianMs }));
if (process.argv.includes("--check")) {
  assert.ok(batched.medianMs < serial.medianMs, "live batches should beat per-fragment replay");
  assert.ok(global.gc, "run with --expose-gc");
  global.gc();
  const baseline = process.memoryUsage().heapUsed;
  const previous = Array.from({ length: 20 }, () => new WeakRef(stream(history)));
  // WeakRef protège sa cible jusqu'à la fin de la tâche JavaScript.
  await new Promise<void>(resolve => setImmediate(resolve));
  global.gc();
  const liveRetained = process.memoryUsage().heapUsed - baseline;
  const survivingLists = previous.filter(ref => ref.deref() != null).length;
  console.log(JSON.stringify({ liveRetained, survivingLists }));
  assert.equal(survivingLists, 0, "the live index retained closed conversations");
  assert.ok(liveRetained < 8 * 1024 * 1024, "live batches retained over 8 MiB");
}
