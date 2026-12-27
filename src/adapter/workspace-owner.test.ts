// RC.1 permits more than one workspace for a directory. The caller belongs to the second,
// even after its workspace moves away from the directory recorded in the session header.
import assert from "node:assert/strict";
import { asSessionId } from "../dsh.js";
import { openSession } from "../mcp.js";
import { openTranscriptOnce } from "../sessions.js";
import { fakeDsh } from "../test-dsh.js";
import { tempDir } from "../test-tmp.js";
import {
  fakeAgent,
  fakePluginContext,
  fakeSession,
  fakeSessionController,
  fakeWorkspace,
} from "../test-context.js";

const id = asSessionId("caller");
const cwd = "/shared";
const caller = fakeAgent({ id, session: fakeSession({ header: { id, cwd } }) });
const owner = fakeWorkspace("owner", { sessionIds: [id] });
const created: Array<object> = [];

const host = fakePluginContext({
  workspaceRegistry: {
    resolveByPath: async () => fakeWorkspace("first"),
    resolveBySession: (sid) => (sid === id ? owner : undefined),
  },
});

const sessionController = fakeSessionController({
  create: async (request) => {
    created.push(request);

    return { sessionId: asSessionId("new") };
  },
  prompt: async () => ({ accepted: true }),
});

const signal = new AbortController().signal;
const services = { ...host, sessionController };

await openSession(services, caller, { prompt: "go" }, signal);

await openSession(services, caller, { prompt: "go", workspaceId: "chosen" }, signal);

assert.deepEqual(created, [{ workspaceId: "owner" }, { workspaceId: "chosen" }]);

// Older hosts know only the path lookup.
const legacy = { ...host.workspaceRegistry, resolveBySession: undefined };

await openSession({ ...services, workspaceRegistry: legacy }, caller, { prompt: "go" }, signal);

assert.deepEqual(created.at(-1), { workspaceId: "first" });

// An ungrouped caller with two matching directories cannot identify an environment. Preserve
// its cwd without opting the new session into either workspace's additional roots.
const ambiguous = {
  ...host.workspaceRegistry,
  resolveBySession: () => undefined,
  findByMainDirectory: async () => [fakeWorkspace("first"), owner],
};

await openSession({ ...services, workspaceRegistry: ambiguous }, caller, { prompt: "go" }, signal);

assert.deepEqual(created.at(-1), { cwd });

// Reopening an archived, unloaded session must not try to steal it for the first workspace.
const dsh = fakeDsh(tempDir("omc-workspace-owner-"));

try {
  dsh.writeLog(id, cwd, []);
  const restored: Array<string> = [];

  const registry = {
    ...host.workspaceRegistry,
    archivedSessionIds: [id],
    unarchiveSession: async (sid: string) => void restored.push(sid),
  };

  const opened = await openTranscriptOnce(dsh.ctx(), [], cwd, id, (sid) => sid, registry);
  assert.equal(opened.id, id);
  assert.equal(opened.existed, true);
  assert.deepEqual(restored, [id]);
} finally {
  dsh.dispose();
}
