import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./ws";
import { checkpointAfterUser } from "./turnCheckpoint";

const user = (text: string, turnId?: string): AgentEvent =>
  ({ kind: "user", text, ...(turnId ? { meta: { turnId } } : {}) } as AgentEvent);
const end = (turnId: string, snapshotSha?: string): AgentEvent =>
  ({ kind: "done", ok: true, meta: { turnId }, ...(snapshotSha ? { checkpoint: { snapshotSha } } : {}) } as unknown as AgentEvent);

describe("checkpointAfterUser", () => {
  it("rend le point de retour du tour que ce message a ouvert", () => {
    const events = [user("a", "t-1"), end("t-1", "sha-1"), user("b", "t-2"), end("t-2", "sha-2")];
    expect(checkpointAfterUser(events, 0)).toEqual({ turnId: "t-1", snapshotSha: "sha-1" });
    expect(checkpointAfterUser(events, 2)).toEqual({ turnId: "t-2", snapshotSha: "sha-2" });
  });

  it("jamais celui d'un autre tour quand le sien n'en a pas", () => {
    const events = [user("a", "t-1"), end("t-1"), user("b", "t-2"), end("t-2", "sha-2")];
    expect(checkpointAfterUser(events, 0)).toEqual({ turnId: "t-1" });
  });

  it("aucun pour un message ajouté pendant la réponse : il déferait aussi ce que le premier a demandé", () => {
    const events = [
      user("range les figures", "t-1"),
      { kind: "text", text: "Je range.", meta: { turnId: "t-1" } } as AgentEvent,
      user("et renomme-les", "t-1"),
      end("t-1", "sha-1"),
    ];
    expect(checkpointAfterUser(events, 2)).toEqual({ turnId: "t-1" });
    expect(checkpointAfterUser(events, 0)).toEqual({ turnId: "t-1", snapshotSha: "sha-1" });
  });

  it("un ancien message sans tour connu garde le premier point de retour qui suit", () => {
    expect(checkpointAfterUser([user("a"), end("t-1", "sha-1")], 0)).toEqual({ turnId: undefined, snapshotSha: "sha-1" });
  });
});
