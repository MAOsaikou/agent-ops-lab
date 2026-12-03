import { serve } from "@hono/node-server";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { BENCHMARK_CASES } from "../templates/agentops/eval/dataset.js";
import {
  runConcurrentPool,
  summarizeLatencies,
  type HttpConcurrencyLevelSummary,
  type HttpConcurrencySummary,
  type HttpGateRaceSummary,
} from "../templates/agentops/eval/concurrency-bench.js";
import { verifyRunIntegrity } from "../templates/agentops/integrity.js";
import type { AgentRun } from "../templates/agentops/types.js";
import { openAgentRunStore } from "./agent-runs.js";
import { openLlmSettingsStore } from "./llm-settings.js";
import { openPlanStore } from "./plans.js";
import { createPricingApp } from "./pricing-app.js";

export type HttpConcurrencyOptions = {
  readonly concurrencyLevels?: readonly number[];
  readonly requestsPerLevel?: number;
  readonly collaboration?: boolean;
  readonly gateRaceConcurrency?: number;
};

type StartedServer = {
  readonly baseUrl: string;
  close(): Promise<void>;
};

async function startIsolatedServer(tmpDir: string): Promise<StartedServer> {
  const planStore = openPlanStore(path.join(tmpDir, "plans"));
  const agentRuns = openAgentRunStore(path.join(tmpDir, "agent-runs"));
  const llmSettings = openLlmSettingsStore(null, {});
  const app = createPricingApp({ store: planStore, agentRuns, llmSettings });

  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve(
      { fetch: app.fetch, hostname: "127.0.0.1", port: 0 },
      () => resolve(instance),
    );
  });

  const addr = server.address() as AddressInfo | null;
  if (addr === null || typeof addr === "string") {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    throw new Error("failed to resolve ephemeral server port");
  }

  return {
    baseUrl: `http://127.0.0.1:${String(addr.port)}`,
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function selectBenchmarkPayloads(): readonly string[] {
  const payloads = BENCHMARK_CASES.filter(
    (item) =>
      item.archetype === "standard" ||
      item.archetype === "cash_constraint" ||
      item.archetype === "conflict_evidence",
  ).map((item) => item.taskText);
  if (payloads.length === 0) {
    throw new Error("no eligible benchmark payloads for HTTP concurrency test");
  }
  return payloads;
}

function roundMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

async function runGateRaceCheck(baseUrl: string, raceConcurrency: number): Promise<HttpGateRaceSummary> {
  const runId = "bench-gate-race";
  const createRes = await fetch(`${baseUrl}/api/agentops/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: runId,
      task: BENCHMARK_CASES[0]!.taskText,
      autoApprove: false,
      collaboration: true,
    }),
  });
  if (createRes.status !== 201) {
    throw new Error(`failed to create gate-race run: HTTP ${String(createRes.status)}`);
  }

  const statuses = await Promise.all(
    Array.from({ length: raceConcurrency }, async (_, idx) => {
      const candidateId = idx % 2 === 0 ? "profit" : "match";
      const res = await fetch(`${baseUrl}/api/agentops/runs/${runId}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approve", candidateId }),
      });
      return res.status;
    }),
  );

  let approved200 = 0;
  let conflict409 = 0;
  let otherErrors = 0;
  for (const status of statuses) {
    if (status === 200) approved200 += 1;
    else if (status === 409) conflict409 += 1;
    else otherErrors += 1;
  }

  const finalRes = await fetch(`${baseUrl}/api/agentops/runs/${runId}`);
  if (finalRes.status !== 200) {
    throw new Error(`failed to read final gate-race run: HTTP ${String(finalRes.status)}`);
  }
  const finalRun = (await finalRes.json()) as AgentRun;
  const integrity = verifyRunIntegrity(finalRun);

  return {
    raceConcurrency,
    approved200,
    conflict409,
    otherErrors,
    finalStatus: finalRun.status,
    finalIntegrityOk: integrity.chainOk && integrity.fingerprintOk,
  };
}

/**
 * 维度 B：隔离启动真实 Hono HTTP 服务与磁盘持久化存储，执行多并发压力测试与拍板门并发冲突测试。
 */
export async function runHttpConcurrencyBenchmark(
  options: HttpConcurrencyOptions = {},
): Promise<HttpConcurrencySummary> {
  const concurrencyLevels = options.concurrencyLevels ?? [1, 5, 10, 20, 50];
  const requestsPerLevel = Math.max(1, options.requestsPerLevel ?? 50);
  const collaboration = options.collaboration ?? true;
  const gateRaceConcurrency = Math.max(2, options.gateRaceConcurrency ?? 10);

  const payloads = selectBenchmarkPayloads();
  const tmpDir = mkdtempSync(path.join(tmpdir(), "agentops-http-bench-"));
  const server = await startIsolatedServer(tmpDir);

  try {
    // 3 次预热，不计入正式统计
    for (let w = 0; w < 3; w += 1) {
      await fetch(`${server.baseUrl}/api/agentops/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: `warmup-${String(w)}`,
          task: payloads[w % payloads.length]!,
          autoApprove: true,
          collaboration,
        }),
      });
    }

    const levels: HttpConcurrencyLevelSummary[] = [];

    for (const concurrency of concurrencyLevels) {
      const wallStarted = performance.now();
      const results = await runConcurrentPool(requestsPerLevel, concurrency, async (index) => {
        const expectedId = `http-c${String(concurrency)}-${String(index)}`;
        const task = payloads[index % payloads.length]!;
        const started = performance.now();
        try {
          const res = await fetch(`${server.baseUrl}/api/agentops/runs`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              id: expectedId,
              task,
              autoApprove: true,
              collaboration,
            }),
          });
          const elapsedMs = performance.now() - started;
          if (res.status !== 201) {
            return { ok: false, integrityOk: false, elapsedMs };
          }
          const run = (await res.json()) as AgentRun;
          const integrity = verifyRunIntegrity(run);
          const idMatch = run.id === expectedId;
          return {
            ok: idMatch,
            integrityOk: idMatch && integrity.chainOk && integrity.fingerprintOk,
            elapsedMs,
          };
        } catch {
          return {
            ok: false,
            integrityOk: false,
            elapsedMs: performance.now() - started,
          };
        }
      });

      const wallTimeMs = performance.now() - wallStarted;
      const succeeded = results.filter((item) => item.ok).length;
      const failed = results.length - succeeded;
      const integrityPassed = results.filter((item) => item.integrityOk).length;

      levels.push({
        concurrency,
        totalRequests: requestsPerLevel,
        succeeded,
        failed,
        successRate: results.length === 0 ? 0 : succeeded / results.length,
        integrityPassed,
        integrityRate: succeeded === 0 ? 0 : integrityPassed / succeeded,
        wallTimeMs: roundMetric(wallTimeMs),
        qps: wallTimeMs > 0 ? roundMetric(requestsPerLevel / (wallTimeMs / 1000)) : 0,
        latency: summarizeLatencies(results.map((item) => item.elapsedMs)),
      });
    }

    const gateRace = await runGateRaceCheck(server.baseUrl, gateRaceConcurrency);

    return {
      collaboration,
      requestsPerLevel,
      levels,
      gateRace,
    };
  } finally {
    await server.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
