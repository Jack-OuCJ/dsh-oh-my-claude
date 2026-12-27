// Exercise RC.1's Cordis effects, directory and streaming call through a local fixture, not Claude.
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { createUserMessage, LlmRuntime, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import type { MessageSourceMap, StreamChunk } from "@deepseek-ai/dsh-llm/types";
import { apply, ClaudeCodeAdapter, Config, noticeSource } from "../adapter.js";
import { fakePluginContext } from "../test-context.js";
import { tempDir } from "../test-tmp.js";
import { registerMount } from "./ssh-boxes.js";

const bin = process.env.PATH?.split(":")[0];

assert.ok(bin && process.env.DSH_OMC_STATE_DIR, "run through tools/run-tests.ts");

const stub = process.platform === "darwin" ? "/usr/bin/false" : "/bin/false";

for (const name of ["security", "claude", "ssh"]) {
  assert.equal(realpathSync(join(bin, name)), realpathSync(stub));
}

const command = join(tempDir("omc-provider-"), "offline");

writeFileSync(
  command,
  `#!/bin/sh
case "$1" in
  --help) echo '--effort --model' ;;
  --version) echo '2.1.357' ;;
  auth) echo '{"loggedIn":true}' ;;
  -p)
    case "$*" in *'--model offline --effort high'*) : ;; *) exit 1 ;; esac
    echo '{"type":"assistant","message":{"content":[{"type":"text","text":"fixture reply"}]}}'
    echo '{"type":"result","subtype":"success","is_error":false,"result":"fixture reply"}' ;;
  *) exit 1 ;;
esac
`,
  { mode: 0o700 },
);

// Both the type-only Client map and Host constructors must see the same sources. An undeclared
// producer must still fail type checking; no catch-all source or legacy plugin wrapper is valid.
const notice: MessageSourceMap["dsh-oh-my-claude" | "user"] = noticeSource("ready", false);

const skill: MessageSourceMap["skill-invocation"] = {
  kind: "skill-invocation",
  name: "offline",
  form: "instructions",
};

for (const source of [notice, skill]) {
  const message = createUserMessage({ content: [{ type: "text", text: "ready" }], source });
  assert.deepEqual(message.source, source);
}

// @ts-expect-error A producer cannot send an undeclared source kind.
createUserMessage({ content: [], source: { kind: "undeclared-omc-source" } });

const ctx = new Context();

await ctx.plugin(LlmRuntime);

try {
  const host = fakePluginContext({
    llm: {
      registerConfigurableProviders: (rows) => ctx.llm.registerConfigurableProviders(rows),
      registerAdapter: (providers, adapter) => ctx.llm.registerAdapter(providers, adapter),
    },
  });

  const provider = "claude-code-work";

  const config = Config({
    command,
    spawn: "node",
    providerId: provider,
    providerName: "Work",
    customModels: [{ model: "offline", contextWindow: 64_000, efforts: ["high"] }],
  });

  const mount = registerMount(host, new ClaudeCodeAdapter(host, config), (level, text) => {
    assert.fail(`${level}: ${text}`);
  });

  assert.ok(mount);
  assert.deepEqual(ctx.llm.listProviders(), [{ id: provider, name: "Work" }]);

  // RC.1 rejects the duplicate directory before registering the second adapter. A competing
  // account and SSH box must not evict the owner or abort the rest of the reconciliation.
  const warnings: Array<string> = [];

  const duplicate = registerMount(host, new ClaudeCodeAdapter(host, config), (level, text) => {
    assert.equal(level, "warn");
    warnings.push(text);
  });

  assert.equal(duplicate, undefined);
  assert.match(warnings[0] ?? "", /claude-code-work not mounted/);
  assert.deepEqual(ctx.llm.listProviders(), [{ id: provider, name: "Work" }]);
  assert.equal(ctx.llm.listConfigurableProviders().length, 1);
  mount.disposeAdapter();
  mount.disposeDirectory();
  assert.deepEqual(ctx.llm.listProviders(), []);
  assert.deepEqual(ctx.llm.listConfigurableProviders(), []);

  // Configurable providers mounted by Cordis must point at the actual patch row, even when
  // the user's row id differs from the provider id. A login probe can decorate only the live name.
  const fiber = { uid: 1, entry: { options: { id: "team-account" } } };
  apply({ ...host, fiber }, config);
  assert.deepEqual(ctx.llm.listConfigurableProviders(), [
    { provider, displayName: "Work", settingsNs: "team-account", settingsPath: [] },
  ]);

  const call = await ctx.llm.prepareCall({
    provider,
    model: "offline",
    reasoningEffort: ReasoningEffortId("high"),
  });

  assert.equal(call.config.reasoningEffort, "high");
  assert.equal(call.context?.contextWindow, 64_000);

  const reply: Array<StreamChunk> = [];

  for await (const chunk of call.stream({
    ...call.config,
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  })) {
    reply.push(chunk);
  }

  const texts = reply.flatMap((chunk) => (chunk.type === "text-delta" ? [chunk.text] : []));
  assert.deepEqual(texts, ["fixture reply"]);
  assert.deepEqual(reply.at(-1), { type: "finish", reason: { kind: "stop" } });
  await assert.rejects(
    ctx.llm.prepareCall({ provider, model: "offline", reasoningEffort: ReasoningEffortId("low") }),
    /low/,
  );
} finally {
  await ctx.fiber.dispose();
}
