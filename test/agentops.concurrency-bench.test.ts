import { expect, test } from "vitest";

import { runHttpConcurrencyBenchmark } from "../src/server/concurrency-bench.js";
import {
  formatConcurrencyBenchmarkMarkdown,
  measureMaxParallelOverlap,
  runEngineConcurrencyBenchmark,
  runSchedulingBaselineComparison,
  summarizeLatencies,
  type FullConcurrencyBenchmarkReport,
} from "../src/templates/agentops/eval/concurrency-bench.js";

test("summarizeLatencies and measureMaxParallelOverlap compute exact bounds", () => {
  const stats = summarizeLatencies([10, 50, 20, 40, 30]);
  expect(stats.count).toBe(5);
  expect(stats.minMs).toBe(10);
  expect(stats.p50Ms).toBe(30);
  expect(stats.p95Ms).toBe(50);
  expect(stats.maxMs).toBe(50);
  expect(stats.meanMs).toBe(30);

  const parallelTraces = [
    { nodeId: "buyer", queued: 0, started: 10, finished: 50 },
    { nodeId: "pricer", queued: 0, started: 11, finished: 51 },
    { nodeId: "marketer", queued: 0, started: 12, finished: 52 },
  ];
  expect(measureMaxParallelOverlap(parallelTraces, ["buyer", "pricer", "marketer"])).toBe(3);

  const serialTraces = [
    { nodeId: "buyer", queued: 0, started: 10, finished: 20 },
    { nodeId: "pricer", queued: 20, started: 20, finished: 30 },
    { nodeId: "marketer", queued: 30, started: 30, finished: 40 },
  ];
  expect(measureMaxParallelOverlap(serialTraces, ["buyer", "pricer", "marketer"])).toBe(1);
});

test("scheduling baseline comparison proves parallel-dag speedup over serial", async () => {
  const result = await runSchedulingBaselineComparison({
    iterations: 4,
    warmup: 1,
    simulatedAgentDelayMs: 20,
  });

  const parallel = result.topologies.find((item) => item.mode === "parallel-dag");
  const serial = result.topologies.find((item) => item.mode === "serial");
  const single = result.topologies.find((item) => item.mode === "single-agent");

  expect(parallel).toBeDefined();
  expect(serial).toBeDefined();
  expect(single).toBeDefined();
  expect(parallel?.successRate).toBe(1);
  expect(serial?.successRate).toBe(1);
  expect(single?.successRate).toBe(1);
  expect(parallel?.hashConsistent).toBe(true);
  expect(serial?.hashConsistent).toBe(true);
  expect(parallel?.maxObservedParallelism).toBe(3);
  expect(serial?.maxObservedParallelism).toBe(1);
  expect(result.speedupVsSerial).toBeGreaterThan(1.5);
});

test("engine SQLite WAL concurrency benchmark completes without lock or hash errors", async () => {
  const result = await runEngineConcurrencyBenchmark({
    concurrencyLevels: [1, 4],
    tasksPerLevel: 8,
    simulatedAgentDelayMs: 5,
    serialCompareConcurrency: 4,
  });

  expect(result.levels).toHaveLength(2);
  for (const level of result.levels) {
    expect(level.successRate).toBe(1);
    expect(level.failed).toBe(0);
    expect(level.hashIntegrityRate).toBe(1);
    expect(level.eventsWritten).toBeGreaterThan(0);
  }
  expect(result.serialBaseline?.successRate).toBe(1);
  expect(result.serialBaseline?.maxObservedParallelism).toBe(1);
});

test("HTTP gateway concurrency and gate race benchmark preserves SHA-256 integrity", async () => {
  const httpBenchmark = await runHttpConcurrencyBenchmark({
    concurrencyLevels: [1, 4],
    requestsPerLevel: 6,
    collaboration: true,
    gateRaceConcurrency: 6,
  });

  expect(httpBenchmark.levels).toHaveLength(2);
  for (const level of httpBenchmark.levels) {
    expect(level.successRate).toBe(1);
    expect(level.integrityRate).toBe(1);
    expect(level.qps).toBeGreaterThan(0);
  }

  expect(httpBenchmark.gateRace.approved200).toBeGreaterThanOrEqual(1);
  expect(httpBenchmark.gateRace.otherErrors).toBe(0);
  expect(httpBenchmark.gateRace.finalStatus).toBe("completed");
  expect(httpBenchmark.gateRace.finalIntegrityOk).toBe(true);

  const scheduling = await runSchedulingBaselineComparison({
    iterations: 2,
    warmup: 0,
    simulatedAgentDelayMs: 0,
  });
  const engine = await runEngineConcurrencyBenchmark({
    concurrencyLevels: [1],
    tasksPerLevel: 2,
    simulatedAgentDelayMs: 0,
    serialCompareConcurrency: 0,
  });

  const fullReport: FullConcurrencyBenchmarkReport = {
    env: {
      timestamp: "2026-11-27T00:00:00.000Z",
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuCores: 4,
    },
    schedulingWithIoDelay: scheduling,
    schedulingZeroDelay: scheduling,
    httpBenchmark,
    engineBenchmark: engine,
  };

  const markdown = formatConcurrencyBenchmarkMarkdown(fullReport);
  expect(markdown).toContain("并行 DAG 调度");
  expect(markdown).toContain("简单串行调度");
  expect(markdown).toContain("人工拍板门并发冲突测试");
  expect(markdown).toContain("SQLite WAL");
});
