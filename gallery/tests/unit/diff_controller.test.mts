import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context: import("node:vm").Context = {};
vm.runInNewContext(source, context);
const core = context.AtelierStudioCore;

test("typed diff controller preserves the legacy journal contract and DOM mapping", () => {
  const elements = Object.fromEntries(["diffGrp", "diffTag", "diffPrev", "diffNext", "diffRestore"]
    .map((id) => [id, {id}]));
  const calls: any[] = [];
  const journal = {
    push: (...args) => calls.push(args),
    isShown: () => true,
    isBusy: () => false,
    documentText: () => "le vrai texte",
  };
  const controller = core.createStudioDiffController({
    factory: (options) => {
      assert.equal(options.els.group.id, "diffGrp");
      assert.equal(options.els.restore.id, "diffRestore");
      return journal;
    },
    getEditor: () => null,
    path: "/tmp/demo.tex",
    notify: (..._args) => {},
    restoreText: async () => true,
    document: {getElementById: (id) => elements[id] || null},
    window: {} as Record<string, any>,
  });
  controller.push("before", "after", {source: "user-save"});
  assert.deepEqual(calls, [["before", "after", {source: "user-save"}]]);
  assert.equal(controller.isShown(), true);
  assert.equal(controller.isBusy(), false);
  assert.equal(controller.documentText(), "le vrai texte");
});

test("un message vide du diff ne retire que le sien", () => {
  const state = {textContent: ""};
  let notify: (message: string) => void = () => undefined;
  core.createStudioDiffController({
    factory: (options) => {
      notify = options.notify;
      return {push: () => undefined, isShown: () => false, isBusy: () => false, documentText: () => null};
    },
    getEditor: () => null,
    path: "/tmp/demo.tex",
    notify: (message: string) => { state.textContent = message; },
    restoreText: async () => true,
    document: {getElementById: (id: string) => id === "state" ? state : null},
    window: {} as Record<string, any>,
  });
  notify("historique non enregistré");
  notify("");
  assert.equal(state.textContent, "");
  notify("historique non enregistré");
  state.textContent = "sauvegarde refusée : le fichier a changé";
  notify("");
  assert.equal(state.textContent, "sauvegarde refusée : le fichier a changé");
});
