import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request } from "@t3tools/client-runtime/rpc";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";

import { connectionAtomRuntime } from "../../connection/runtime";
import { encodePowerShell, wrapScript } from "./prInboxData";

/**
 * The installed server has no "run a command" RPC. A job therefore opens a hidden terminal
 * session (`terminal.open`), types one `powershell -EncodedCommand` line into it, and reads
 * the files that script writes with `projects.readFile`. Raw terminal output is never parsed.
 */

const JOB_DIR = "~/.t3/pr-inbox";
const JOB_THREAD_ID = "aan-pr-inbox";
const POLL_INTERVAL = Duration.millis(400);
const MAX_POLLS = 450; // about three minutes

export interface LocalJobResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const readJobFile = Effect.fn("prInbox.readJobFile")(function* (
  environmentId: EnvironmentId,
  cwd: string,
  name: string,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const result = yield* registry.run(
    environmentId,
    request(WS_METHODS.projectsReadFile, {
      cwd,
      relativePath: `${JOB_DIR}/${name}`,
      allowMissing: true,
    }),
  );
  return result.exists === false ? null : result.contents.replace(/^﻿/, "");
});

/** A file a past job saved with `cacheAs`, or null. Reads only: no terminal, so it answers at once. */
export const readCachedFile = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:pr-inbox:read-cache",
  execute: Effect.fn("prInbox.readCachedFile")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly name: string;
  }) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const result = yield* registry
      .run(
        input.environmentId,
        request(WS_METHODS.projectsReadFile, {
          cwd: "C:\\",
          relativePath: `${JOB_DIR}/${input.name}`,
          allowMissing: true,
        }),
      )
      .pipe(
        Effect.retry({
          while: (error) => error._tag === "EnvironmentRpcUnavailableError",
          schedule: Schedule.spaced(Duration.millis(250)),
          times: 80,
        }),
      );
    return result.exists === false ? null : result.contents.replace(/^\uFEFF/, "");
  }),
});

export const runLocalJob = Effect.fn("prInbox.runLocalJob")(function* (input: {
  readonly environmentId: EnvironmentId;
  readonly script: string;
  readonly cacheAs?: string;
}) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const startedAt = yield* Clock.currentTimeMillis;
  const salt = yield* Random.nextIntBetween(0, 36 ** 6);
  const jobId = `job-${startedAt.toString(36)}-${salt.toString(36)}`;
  const terminalId = jobId;
  const encoded = encodePowerShell(wrapScript(jobId, input.script, input.cacheAs));
  // The terminal needs an absolute folder that exists; the server's own cwd always does.
  // Right after a reload the environment is still connecting: wait for it, up to ~20 s.
  const config = yield* registry
    .run(input.environmentId, request(WS_METHODS.serverGetConfig, {}))
    .pipe(
      Effect.retry({
        while: (error) => error._tag === "EnvironmentRpcUnavailableError",
        schedule: Schedule.spaced(Duration.seconds(1)),
        times: 20,
      }),
    );

  yield* registry.run(
    input.environmentId,
    request(WS_METHODS.terminalOpen, {
      threadId: JOB_THREAD_ID,
      terminalId,
      cwd: config.cwd,
      env: { NO_COLOR: "1", GH_PROMPT_DISABLED: "1", GH_PAGER: "" },
    }),
  );

  const run = Effect.gen(function* () {
    yield* registry.run(
      input.environmentId,
      request(WS_METHODS.terminalWrite, {
        threadId: JOB_THREAD_ID,
        terminalId,
        // `; exit` ends the hidden shell with the job, even when a reload kills this page
        // before its terminal.close below can run.
        data: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}; exit\r`,
      }),
    );
    for (let poll = 0; poll < MAX_POLLS; poll += 1) {
      const done = yield* readJobFile(input.environmentId, config.cwd, `${jobId}.done`);
      if (done !== null && done.trim() !== "") {
        const stdout = (yield* readJobFile(input.environmentId, config.cwd, `${jobId}.out`)) ?? "";
        const stderr = (yield* readJobFile(input.environmentId, config.cwd, `${jobId}.err`)) ?? "";
        return {
          exitCode: Number.parseInt(done.trim(), 10) || 0,
          stdout,
          stderr,
        } as LocalJobResult;
      }
      yield* Effect.sleep(POLL_INTERVAL);
    }
    return { exitCode: 124, stdout: "", stderr: "La tarea tardó demasiado." } as LocalJobResult;
  });

  return yield* run.pipe(
    Effect.ensuring(
      registry
        .run(
          input.environmentId,
          request(WS_METHODS.terminalClose, {
            threadId: JOB_THREAD_ID,
            terminalId,
            deleteHistory: true,
          }),
        )
        .pipe(Effect.ignore),
    ),
  );
});

export const localJobCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:pr-inbox:local-job",
  execute: (input: {
    readonly environmentId: EnvironmentId;
    readonly script: string;
    readonly cacheAs?: string;
  }) => runLocalJob(input),
});
