// The part of the event stream's connect snapshot that needs a read (a file, the hints store), and
// the reply builders its kinds share with their routes, so a frame and a route answer are one
// function's output. The hub writes this part once the connection is registered (src/events.ts).
import { join } from "node:path";
import type { PluginContext } from "../dsh.js";
import type { OmcEvent } from "../events.js";
import { SESSION_ID } from "../test-gate.js";
import type { TestGateRun } from "../test-gate.js";
import { readRunFile, runDirIn } from "../test-gate-files.js";
import { ENGINE_ON_KEY, engineSendsDshPrompt, presetOfSession } from "./engine-mode.js";

/** A mount keeps Claude's prompt, replaces it with dsh's, or appends dsh's to it. */
export type SystemPromptMode = "claude" | "dsh" | "append";

/** Apply the same preset override as engineOverlay, unless the preset skips this option. */
export const systemPromptMode = (
  own: SystemPromptMode,
  sends: boolean,
  engine: "dsh" | "append" = "dsh",
): SystemPromptMode => (sends ? engine : own);

/** The `GET /starter` body: the session's saved opener and the default one, "" for none. */
export const starterReply = (
  starters: ReadonlyMap<string, string> | undefined,
  session: string,
) => ({
  session: starters?.get(session) ?? "",
  fallback: starters?.get("default") ?? "",
});

/** The `GET /test-gate/run` body for `session`, or undefined for an id that is not a session id
 *  (the path is built from it, so nothing else is read). */
export async function runReply(
  stateDir: string,
  session: string,
): Promise<{ run: TestGateRun | null } | undefined> {
  if (!SESSION_ID.test(session)) {
    return undefined;
  }

  return { run: await readRunFile(join(runDirIn(stateDir), `${session}.json`)) };
}

/** What the late snapshot reads. `mounts` lists each Claude mount's id with its own
 *  `systemPrompt`, the ids the client passes as `provider`; `hints` reads the hints store, passed
 *  in because the reader lives beside the routes, which import this module. */
export interface LateSnapshotDeps {
  starters: ReadonlyMap<string, string> | undefined;
  stateDir: string;
  hints: () => Promise<Readonly<Record<string, boolean | number>>>;
  ctx: PluginContext | undefined;
  mounts: () => Iterable<readonly [string, SystemPromptMode | undefined, ("dsh" | "append")?]>;
}

/**
 * The open session's starter, test-gate run and system-prompt modes, for a stream that serves
 * `session`; nothing for the tab-wide stream. Each part that fails to read is left out: its
 * widget reads its route when no frame lands. The system-prompt frame answers for every mount,
 * so the client picks its own with the provider it already resolves; `fallback` is the answer
 * the route gives a provider it does not know (no mount of its own, so "claude" plus engine mode).
 */
export async function lateSnapshot(
  deps: LateSnapshotDeps,
  session: string | null,
): Promise<Array<OmcEvent>> {
  if (session === null) {
    return [];
  }

  const out: Array<OmcEvent> = [
    { kind: "starter", session, data: starterReply(deps.starters, session) },
  ];

  try {
    const run = await runReply(deps.stateDir, session);

    if (run !== undefined) {
      out.push({ kind: "test-gate-run", session, data: run });
    }
  } catch {
    // the card reads its route
  }

  try {
    const hints: Readonly<Record<string, boolean | number>> = await deps.hints().catch(() => ({}));
    const preset = presetOfSession(deps.ctx, session);
    const sends = engineSendsDshPrompt(hints, preset);

    const modes = Object.fromEntries(
      [...deps.mounts()].map(([id, own, engine]) => [
        id,
        systemPromptMode(own ?? "claude", sends, engine),
      ]),
    );

    // A blank or imported session can change preset before its first turn under a recorded one.
    // Stamp the frame so the client can discard it after a switch. Without a known preset under
    // engine mode, the mount alone cannot answer: let the row read its route.
    if (preset !== null || hints[ENGINE_ON_KEY] !== true) {
      out.push({
        kind: "system-prompt",
        session,
        data: { modes, fallback: systemPromptMode("claude", sends), preset, exact: true },
      });
    }
  } catch {
    // the row reads its route
  }

  return out;
}
