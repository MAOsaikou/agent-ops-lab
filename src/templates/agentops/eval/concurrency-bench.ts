import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import type { AgentSpec } from "../../../engine/agents/registry.js";
import { openEventStore } from "../../../engine/events/store.js";
import {
  parseAgentId,
  parseNodeId,
  parseRunId,
  parseSemVer,
  parseSkillTag,
  parseUnitInterval,
  parseVerifierId,
  parseWorkflowId,
  type AgentId,
  type PromptHash,
  type WorkflowId,
} from "../../../engine/ids.js";
import type { LlmClient } from "../../../engine/llm/client.js";
import { promptHash } from "../../../engine/llm/hash.js";
import { createToolRegistry } from "../../../engine/tools/registry.js";
import { runWorkflow, type AgentSource, type NodeTrace, type Verifier } from "../../../engine/workflow/executor.js";
import { parseWorkflowDocument, type WorkflowDocument } from "../../../engine/workflow/schema.js";

export type LatencyStats = {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
};

export type SchedulingTopologyMode = "parallel-dag" | "serial" | "single-agent";

export type SchedulingTopologyReport = {
  readonly mode: SchedulingTopologyMode;
  readonly label: string;
  readonly iterations: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly successRate: number;
  readonly hashConsistent: boolean;
  readonly terminalHash: string;
  readonly maxObservedParallelism: number;
  readonly wallTimeMs: number;
  readonly throughputTasksPerSec: number;
  readonly latency: LatencyStats;
};

export type SchedulingComparisonOptions = {
  readonly iterations?: number;
  readonly warmup?: number;
  readonly simulatedAgentDelayMs?: number;
};

export type SchedulingComparisonResult = {
  readonly simulatedAgentDelayMs: number;
  readonly iterations: number;
  readonly warmup: number;
  readonly topologies: readonly SchedulingTopologyReport[];
  readonly speedupVsSerial: number;
  readonly latencyReductionPctVsSerial: number;
};

export type EngineConcurrencyMode = "parallel-dag" | "serial";

export type EngineConcurrencyLevelReport = {
  readonly concurrency: number;
  readonly mode: EngineConcurrencyMode;
  readonly totalTasks: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly successRate: number;
  readonly hashIntegrityRate: number;
  readonly wallTimeMs: number;
  readonly throughputTasksPerSec: number;
  readonly eventsWritten: number;
  readonly eventsPerSec: number;
  readonly maxObservedParallelism: number;
  readonly latency: LatencyStats;
};

export type EngineConcurrencyOptions = {
  readonly concurrencyLevels?: readonly number[];
  readonly tasksPerLevel?: number;
  readonly simulatedAgentDelayMs?: number;
  readonly serialCompareConcurrency?: number;
};

export type EngineConcurrencyResult = {
  readonly simulatedAgentDelayMs: number;
  readonly tasksPerLevel: number;
  readonly levels: readonly EngineConcurrencyLevelReport[];
  readonly serialBaseline?: EngineConcurrencyLevelReport;
};

export type HttpConcurrencyLevelSummary = {
  readonly concurrency: number;
  readonly totalRequests: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly successRate: number;
  readonly integrityPassed: number;
  readonly integrityRate: number;
  readonly wallTimeMs: number;
  readonly qps: number;
  readonly latency: LatencyStats;
};

export type HttpGateRaceSummary = {
  readonly raceConcurrency: number;
  readonly approved200: number;
  readonly conflict409: number;
  readonly otherErrors: number;
  readonly finalStatus: string;
  readonly finalIntegrityOk: boolean;
};

export type HttpConcurrencySummary = {
  readonly collaboration: boolean;
  readonly requestsPerLevel: number;
  readonly levels: readonly HttpConcurrencyLevelSummary[];
  readonly gateRace: HttpGateRaceSummary;
};

export type ConcurrencyBenchmarkEnvironment = {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuCores: number;
};

export type FullConcurrencyBenchmarkReport = {
  readonly env: ConcurrencyBenchmarkEnvironment;
  readonly schedulingWithIoDelay: SchedulingComparisonResult;
  readonly schedulingZeroDelay: SchedulingComparisonResult;
  readonly httpBenchmark: HttpConcurrencySummary;
  readonly engineBenchmark: EngineConcurrencyResult;
};

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index] ?? 0;
}

/**
 * 计算延迟样本统计量（min / p50 / p95 / p99 / max / mean，单位 ms）。
 */
export function summarizeLatencies(samples: readonly number[]): LatencyStats {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 };
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    minMs: roundMs(sorted[0] ?? 0),
    p50Ms: roundMs(percentile(sorted, 50)),
    p95Ms: roundMs(percentile(sorted, 95)),
    p99Ms: roundMs(percentile(sorted, 99)),
    maxMs: roundMs(sorted[sorted.length - 1] ?? 0),
    meanMs: roundMs(sum / sorted.length),
  };
}

/**
 * 通过时间线扫描计算目标节点集合的最大真实并发重叠度。
 * 同一时间点先处理结束（-1）再处理开始（+1），保证严格串行节点重叠度为 1。
 */
export function measureMaxParallelOverlap(
  traces: readonly NodeTrace[],
  nodeIds: readonly string[],
): number {
  const target = new Set(nodeIds);
  const points: { time: number; delta: number }[] = [];
  let matched = 0;

  for (const trace of traces) {
    if (!target.has(trace.nodeId)) continue;
    matched += 1;
    if (trace.finished > trace.started) {
      points.push({ time: trace.started, delta: 1 });
      points.push({ time: trace.finished, delta: -1 });
    }
  }

  if (matched === 0) return 0;
  if (points.length === 0) return 1;

  points.sort((left, right) => left.time - right.time || left.delta - right.delta);
  let active = 0;
  let peak = 1;
  for (const point of points) {
    active += point.delta;
    if (active > peak) peak = active;
  }
  return peak;
}

/**
 * 以严格上限 `concurrency` 执行一批异步任务的通用工作池。
 */
export async function runConcurrentPool<T>(
  total: number,
  concurrency: number,
  worker: (index: number) => Promise<T>,
): Promise<T[]> {
  if (total <= 0) return [];
  const limit = Math.max(1, Math.min(total, Math.floor(concurrency)));
  const results = new Array<T>(total);
  let cursor = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= total) break;
      results[index] = await worker(index);
    }
  });

  await Promise.all(runners);
  return results;
}

const WORKFLOW_ID: WorkflowId = parseWorkflowId("bench_flow");
const SPECIALIST_NODE_IDS = ["buyer", "pricer", "marketer"] as const;
const DELAYED_NODES = new Set<string>(["buyer", "pricer", "marketer", "generalist"]);
const VERIFIER_ID = parseVerifierId("bench.ok");

function buildBenchAgentSource(): AgentSource {
  const specs = new Map<AgentId, AgentSpec>();
  const definitions: readonly { id: string; skill: string; role: string }[] = [
    { id: "planner", skill: "planning", role: "任务规划" },
    { id: "buyer", skill: "procurement", role: "采购压力分析" },
    { id: "pricer", skill: "pricing", role: "定价利润审计" },
    { id: "marketer", skill: "marketing", role: "推广现金评估" },
    { id: "generalist", skill: "general", role: "单Agent串行汇总" },
  ];

  for (const item of definitions) {
    const id = parseAgentId(item.id);
    specs.set(id, {
      id,
      version: parseSemVer("1.0.0"),
      role: item.role,
      promptTemplateId: `bench-${item.id}-v1`,
      tools: [],
      memory: "none",
      capabilities: { [parseSkillTag(item.skill)]: parseUnitInterval(0.95) },
      model: "bench-mock",
      budget: { maxCallsPerRound: 4, maxTokensPerRound: 128 },
    });
  }

  return {
    resolve(id: AgentId): AgentSpec {
      const spec = specs.get(id);
      if (spec === undefined) throw new Error(`missing bench agent ${id}`);
      return spec;
    },
    promptHashOf(spec: AgentSpec): PromptHash {
      return promptHash(`${spec.id}@${spec.version}:${spec.promptTemplateId}`);
    },
  };
}

function buildBenchWorkflowDocument(mode: SchedulingTopologyMode): WorkflowDocument {
  if (mode === "parallel-dag") {
    return parseWorkflowDocument({
      workflows: [
        {
          id: "bench_flow",
          nodes: [
            { kind: "agent", id: "plan", agent: "planner", task: "plan_task", dependsOn: [] },
            { kind: "agent", id: "buyer", agent: "buyer", task: "buyer_task", dependsOn: [] },
            { kind: "agent", id: "pricer", agent: "pricer", task: "pricer_task", dependsOn: [] },
            { kind: "agent", id: "marketer", agent: "marketer", task: "marketer_task", dependsOn: [] },
            {
              kind: "parallel",
              id: "experts",
              branches: ["buyer", "pricer", "marketer"],
              join: "all",
              dependsOn: ["plan"],
            },
            { kind: "verify", id: "check", pipeline: ["bench.ok"], dependsOn: ["experts"] },
            { kind: "commit", id: "seal", dependsOn: ["check"] },
          ],
        },
      ],
    });
  }

  if (mode === "serial") {
    return parseWorkflowDocument({
      workflows: [
        {
          id: "bench_flow",
          nodes: [
            { kind: "agent", id: "plan", agent: "planner", task: "plan_task", dependsOn: [] },
            { kind: "agent", id: "buyer", agent: "buyer", task: "buyer_task", dependsOn: ["plan"] },
            { kind: "agent", id: "pricer", agent: "pricer", task: "pricer_task", dependsOn: ["buyer"] },
            { kind: "agent", id: "marketer", agent: "marketer", task: "marketer_task", dependsOn: ["pricer"] },
            { kind: "verify", id: "check", pipeline: ["bench.ok"], dependsOn: ["marketer"] },
            { kind: "commit", id: "seal", dependsOn: ["check"] },
          ],
        },
      ],
    });
  }

  return parseWorkflowDocument({
    workflows: [
      {
        id: "bench_flow",
        nodes: [
          { kind: "agent", id: "plan", agent: "planner", task: "plan_task", dependsOn: [] },
          { kind: "agent", id: "generalist", agent: "generalist", task: "single_task", dependsOn: ["plan"] },
          { kind: "verify", id: "check", pipeline: ["bench.ok"], dependsOn: ["generalist"] },
          { kind: "commit", id: "seal", dependsOn: ["check"] },
        ],
      },
    ],
  });
}

function createBenchLlm(delayMs: number): LlmClient {
  return {
    async complete(request) {
      if (delayMs > 0 && DELAYED_NODES.has(request.nodeId)) {
        await new Promise((resolve) => {
          setTimeout(resolve, delayMs);
        });
      }
      return {
        text: `${request.nodeId}:ok`,
        usage: { promptTokens: 24, completionTokens: 12 },
      };
    },
  };
}

function benchVerifiers(mode: SchedulingTopologyMode): ReadonlyMap<typeof VERIFIER_ID, Verifier> {
  const requiredId = parseNodeId(mode === "single-agent" ? "generalist" : "marketer");
  return new Map<typeof VERIFIER_ID, Verifier>([
    [VERIFIER_ID, (context) => context.output(requiredId) !== null],
  ]);
}

const MODE_LABELS: Readonly<Record<SchedulingTopologyMode, string>> = {
  "parallel-dag": "并行 DAG 调度 (本平台)",
  serial: "简单串行调度 (Serial 基线)",
  "single-agent": "单 Agent 聚合调度 (对照)",
};

/**
 * 维度 A：在受控等价载荷下对比 `parallel-dag` vs `serial` vs `single-agent` 调度延迟与真实并行度。
 */
export async function runSchedulingBaselineComparison(
  options: SchedulingComparisonOptions = {},
): Promise<SchedulingComparisonResult> {
  const iterations = Math.max(1, options.iterations ?? 15);
  const warmup = Math.max(0, options.warmup ?? 2);
  const simulatedAgentDelayMs = Math.max(0, options.simulatedAgentDelayMs ?? 40);

  const tmpDir = mkdtempSync(path.join(tmpdir(), "agentops-sched-bench-"));
  const store = openEventStore(path.join(tmpDir, "sched-bench.sqlite"));
  const agents = buildBenchAgentSource();
  const tools = createToolRegistry();
  const predicates = new Map();
  const llm = createBenchLlm(simulatedAgentDelayMs);
  const modes: readonly SchedulingTopologyMode[] = ["parallel-dag", "serial", "single-agent"];
  const reports: SchedulingTopologyReport[] = [];

  try {
    for (const mode of modes) {
      const document = buildBenchWorkflowDocument(mode);
      const verifiers = benchVerifiers(mode);
      const trackedNodes = mode === "single-agent" ? ["generalist"] : SPECIALIST_NODE_IDS;

      for (let w = 0; w < warmup; w += 1) {
        await runWorkflow({
          document,
          workflowId: WORKFLOW_ID,
          runId: parseRunId(`warm-${mode}-${String(w)}`),
          round: 0,
          events: store,
          agents,
          tools,
          llm,
          predicates,
          verifiers,
          fallback: { fallback: true },
          timeoutMs: 10_000,
          maxAttempts: 1,
        });
      }

      const latencies: number[] = [];
      let succeeded = 0;
      let failed = 0;
      let baseHash = "";
      let hashConsistent = true;
      let maxObservedParallelism = 0;
      const wallStarted = performance.now();

      for (let i = 0; i < iterations; i += 1) {
        const started = performance.now();
        const result = await runWorkflow({
          document,
          workflowId: WORKFLOW_ID,
          runId: parseRunId(`cmp-${mode}-${String(i)}`),
          round: 0,
          events: store,
          agents,
          tools,
          llm,
          predicates,
          verifiers,
          fallback: { fallback: true },
          timeoutMs: 10_000,
          maxAttempts: 1,
        });
        latencies.push(performance.now() - started);

        if (result.status === "completed" && !result.usedFallback && result.deadLetters.length === 0) {
          succeeded += 1;
        } else {
          failed += 1;
        }

        if (baseHash === "") {
          baseHash = result.terminalHash;
        } else if (result.terminalHash !== baseHash) {
          hashConsistent = false;
        }

        const overlap = measureMaxParallelOverlap(result.traces, trackedNodes);
        if (overlap > maxObservedParallelism) maxObservedParallelism = overlap;
      }

      const wallTimeMs = performance.now() - wallStarted;
      reports.push({
        mode,
        label: MODE_LABELS[mode],
        iterations,
        succeeded,
        failed,
        successRate: iterations === 0 ? 0 : succeeded / iterations,
        hashConsistent,
        terminalHash: baseHash,
        maxObservedParallelism,
        wallTimeMs: roundMs(wallTimeMs),
        throughputTasksPerSec: wallTimeMs > 0 ? Math.round((iterations / (wallTimeMs / 1000)) * 100) / 100 : 0,
        latency: summarizeLatencies(latencies),
      });
    }
  } finally {
    store.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const parallel = reports.find((item) => item.mode === "parallel-dag");
  const serial = reports.find((item) => item.mode === "serial");
  const speedupVsSerial =
    parallel !== undefined && serial !== undefined && parallel.latency.p50Ms > 0
      ? Math.round((serial.latency.p50Ms / parallel.latency.p50Ms) * 100) / 100
      : 1;
  const latencyReductionPctVsSerial =
    parallel !== undefined && serial !== undefined && serial.latency.p50Ms > 0
      ? Math.round(((serial.latency.p50Ms - parallel.latency.p50Ms) / serial.latency.p50Ms) * 1000) / 10
      : 0;

  return {
    simulatedAgentDelayMs,
    iterations,
    warmup,
    topologies: reports,
    speedupVsSerial,
    latencyReductionPctVsSerial,
  };
}

/**
 * 维度 C：共享 SQLite WAL 事件库上的引擎多会话并发调度压力测试。
 */
export async function runEngineConcurrencyBenchmark(
  options: EngineConcurrencyOptions = {},
): Promise<EngineConcurrencyResult> {
  const concurrencyLevels = options.concurrencyLevels ?? [1, 5, 10, 20];
  const tasksPerLevel = Math.max(1, options.tasksPerLevel ?? 40);
  const simulatedAgentDelayMs = Math.max(0, options.simulatedAgentDelayMs ?? 20);
  const serialCompareConcurrency = options.serialCompareConcurrency ?? 10;

  const tmpDir = mkdtempSync(path.join(tmpdir(), "agentops-engine-conc-"));
  const store = openEventStore(path.join(tmpDir, "engine-concurrency.sqlite"));
  const agents = buildBenchAgentSource();
  const tools = createToolRegistry();
  const predicates = new Map();
  const llm = createBenchLlm(simulatedAgentDelayMs);

  const runBatch = async (
    mode: EngineConcurrencyMode,
    concurrency: number,
    batchKey: string,
  ): Promise<EngineConcurrencyLevelReport> => {
    const document = buildBenchWorkflowDocument(mode);
    const verifiers = benchVerifiers(mode);
    const wallStarted = performance.now();

    const outcomes = await runConcurrentPool(tasksPerLevel, concurrency, async (index) => {
      const runId = parseRunId(`eng-${batchKey}-${String(index)}`);
      const started = performance.now();
      try {
        const res = await runWorkflow({
          document,
          workflowId: WORKFLOW_ID,
          runId,
          round: 0,
          events: store,
          agents,
          tools,
          llm,
          predicates,
          verifiers,
          fallback: { fallback: true },
          timeoutMs: 15_000,
          maxAttempts: 1,
        });
        const elapsedMs = performance.now() - started;
        const events = store.count(runId);
        const ok = res.status === "completed" && !res.usedFallback && res.deadLetters.length === 0 && events > 0;
        return {
          ok,
          elapsedMs,
          events,
          terminalHash: res.terminalHash,
          overlap: measureMaxParallelOverlap(res.traces, SPECIALIST_NODE_IDS),
        };
      } catch {
        return {
          ok: false,
          elapsedMs: performance.now() - started,
          events: 0,
          terminalHash: "",
          overlap: 0,
        };
      }
    });

    const wallTimeMs = performance.now() - wallStarted;
    const succeeded = outcomes.filter((item) => item.ok).length;
    const failed = outcomes.length - succeeded;
    const baseHash = outcomes.find((item) => item.ok)?.terminalHash ?? "";
    const hashMatches = outcomes.filter((item) => item.ok && item.terminalHash === baseHash).length;
    const eventsWritten = outcomes.reduce((acc, item) => acc + item.events, 0);
    const maxObservedParallelism = outcomes.reduce((max, item) => Math.max(max, item.overlap), 0);

    return {
      concurrency,
      mode,
      totalTasks: tasksPerLevel,
      succeeded,
      failed,
      successRate: outcomes.length === 0 ? 0 : succeeded / outcomes.length,
      hashIntegrityRate: succeeded === 0 ? 0 : hashMatches / succeeded,
      wallTimeMs: roundMs(wallTimeMs),
      throughputTasksPerSec: wallTimeMs > 0 ? Math.round((tasksPerLevel / (wallTimeMs / 1000)) * 100) / 100 : 0,
      eventsWritten,
      eventsPerSec: wallTimeMs > 0 ? Math.round((eventsWritten / (wallTimeMs / 1000)) * 100) / 100 : 0,
      maxObservedParallelism,
      latency: summarizeLatencies(outcomes.map((item) => item.elapsedMs)),
    };
  };

  try {
    // 预热 2 次确保 SQLite schema 与 JIT 就绪
    const warmupDoc = buildBenchWorkflowDocument("parallel-dag");
    const warmupVerifiers = benchVerifiers("parallel-dag");
    for (let w = 0; w < 2; w += 1) {
      await runWorkflow({
        document: warmupDoc,
        workflowId: WORKFLOW_ID,
        runId: parseRunId(`eng-warm-${String(w)}`),
        round: 0,
        events: store,
        agents,
        tools,
        llm,
        predicates,
        verifiers: warmupVerifiers,
        fallback: { fallback: true },
        timeoutMs: 10_000,
        maxAttempts: 1,
      });
    }

    const levels: EngineConcurrencyLevelReport[] = [];
    for (const level of concurrencyLevels) {
      levels.push(await runBatch("parallel-dag", level, `p-c${String(level)}`));
    }

    const serialBaseline =
      serialCompareConcurrency > 0
        ? await runBatch("serial", serialCompareConcurrency, `s-c${String(serialCompareConcurrency)}`)
        : undefined;

    return {
      simulatedAgentDelayMs,
      tasksPerLevel,
      levels,
      ...(serialBaseline === undefined ? {} : { serialBaseline }),
    };
  } finally {
    store.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function pctText(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/**
 * 将三维并发与调度基线对比实测结果格式化为中文 Markdown 报告。
 */
export function formatConcurrencyBenchmarkMarkdown(report: FullConcurrencyBenchmarkReport): string {
  const lines: string[] = [];
  lines.push("# AgentOps Harness 并发调度压力测试与基线对比报告");
  lines.push("");
  lines.push(`- 实测时间：${report.env.timestamp}`);
  lines.push(
    `- 运行环境：Node.js ${report.env.nodeVersion} · ${report.env.platform}/${report.env.arch} · ${String(report.env.cpuCores)} 逻辑核心`,
  );
  lines.push("- 口径说明：全部测试在隔离临时目录与零外部 API 密钥的本地确定性路径下实机运行；维度 A/C 使用受控固定异步节点耗时对比编排拓扑本身，不混入外部网络抖动。");
  lines.push("");

  lines.push("## 一、调度策略对比（并行 DAG vs 简单串行 vs 单 Agent）");
  lines.push("");
  lines.push(
    `### 1.1 受控异步节点耗时（每专家节点耗时 ${String(report.schedulingWithIoDelay.simulatedAgentDelayMs)} ms，每拓扑 ${String(report.schedulingWithIoDelay.iterations)} 轮）`,
  );
  lines.push("");
  lines.push("| 调度模式 | 任务成功率 | 观测最大并行度 | p50 耗时 (ms) | p95 耗时 (ms) | 吞吐 (tasks/s) | 终局哈希一致 |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.schedulingWithIoDelay.topologies) {
    lines.push(
      `| ${row.label} | ${pctText(row.successRate)} (${String(row.succeeded)}/${String(row.iterations)}) | ${String(row.maxObservedParallelism)} | ${String(row.latency.p50Ms)} | ${String(row.latency.p95Ms)} | ${String(row.throughputTasksPerSec)} | ${row.hashConsistent ? "100% 一致" : "不一致"} |`,
    );
  }
  lines.push("");
  lines.push(
    `- **关键结论**：在等价 3 专家负载下，本平台 \`parallel-dag\` 实测最大并行度为 **${String(report.schedulingWithIoDelay.topologies[0]?.maxObservedParallelism ?? 0)}**，\`p50\` 延迟较简单串行基线（\`serial\`）降低 **${String(report.schedulingWithIoDelay.latencyReductionPctVsSerial)}%**，实现 **${String(report.schedulingWithIoDelay.speedupVsSerial)}×** 端到端加速比，耗时逼近单 Agent 却保留完整三方独立风控质询。`,
  );
  lines.push("");

  lines.push(
    `### 1.2 零延时纯引擎调度开销（0 ms 节点延迟，每拓扑 ${String(report.schedulingZeroDelay.iterations)} 轮）`,
  );
  lines.push("");
  lines.push("| 调度模式 | 任务成功率 | p50 耗时 (ms) | p95 耗时 (ms) | 单轮均值 (ms) | 吞吐 (tasks/s) |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.schedulingZeroDelay.topologies) {
    lines.push(
      `| ${row.label} | ${pctText(row.successRate)} | ${String(row.latency.p50Ms)} | ${String(row.latency.p95Ms)} | ${String(row.latency.meanMs)} | ${String(row.throughputTasksPerSec)} |`,
    );
  }
  lines.push("");

  lines.push("## 二、全栈 HTTP 网关多并发压力测试（含 10 角色会签 + SHA-256 验签 + 磁盘落盘）");
  lines.push("");
  lines.push(
    `- 压测接口：\`POST /api/agentops/runs\`（\`collaboration=${String(report.httpBenchmark.collaboration)}\`），每档并发固定发送 **${String(report.httpBenchmark.requestsPerLevel)}** 个真实 HTTP 请求，并对每份响应执行 \`verifyRunIntegrity()\` 事件链与全量指纹验签。`,
  );
  lines.push("");
  lines.push("| 并发度 | 成功率 | SHA-256 验签率 | 总耗时 (ms) | 吞吐 (req/s) | p50 延迟 (ms) | p95 延迟 (ms) | p99 延迟 (ms) |");
  lines.push("| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.httpBenchmark.levels) {
    lines.push(
      `| ${String(row.concurrency)} | ${pctText(row.successRate)} (${String(row.succeeded)}/${String(row.totalRequests)}) | ${pctText(row.integrityRate)} | ${String(row.wallTimeMs)} | ${String(row.qps)} | ${String(row.latency.p50Ms)} | ${String(row.latency.p95Ms)} | ${String(row.latency.p99Ms)} |`,
    );
  }
  lines.push("");

  const race = report.httpBenchmark.gateRace;
  lines.push("### 2.1 人工拍板门并发冲突测试（Gate Race Test）");
  lines.push("");
  lines.push(
    `- 对同一待拍板运行同时发起 **${String(race.raceConcurrency)}** 路并发 \`POST /api/agentops/runs/:id/decision\` 竞争请求：成功放行 **${String(race.approved200)}** 次（HTTP 200），并发冲突拦截 **${String(race.conflict409)}** 次（HTTP 409 \`decision-in-progress\` / \`decision-conflict\`），异常错误 **${String(race.otherErrors)}** 次，最终卷宗状态 \`${race.finalStatus}\`，SHA-256 验签 **${race.finalIntegrityOk ? "通过" : "失败"}**。`,
  );
  lines.push("");

  lines.push("## 三、内核 SQLite WAL 多会话并发调度压测");
  lines.push("");
  lines.push(
    `- 压测条件：共享同一份 SQLite WAL 数据库文件（\`synchronous=NORMAL\`，\`busy_timeout=5000ms\`），每专家节点固定耗时 ${String(report.engineBenchmark.simulatedAgentDelayMs)} ms，每档完成 **${String(report.engineBenchmark.tasksPerLevel)}** 次完整工作流落盘。`,
  );
  lines.push("");
  lines.push("| 并发度 | 调度模式 | 成功率 | 哈希一致性 | 观测并行度 | 吞吐 (tasks/s) | 事件写入 (events/s) | p50 延迟 (ms) | p95 延迟 (ms) |");
  lines.push("| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.engineBenchmark.levels) {
    lines.push(
      `| ${String(row.concurrency)} | ${row.mode} | ${pctText(row.successRate)} | ${pctText(row.hashIntegrityRate)} | ${String(row.maxObservedParallelism)} | ${String(row.throughputTasksPerSec)} | ${String(row.eventsPerSec)} | ${String(row.latency.p50Ms)} | ${String(row.latency.p95Ms)} |`,
    );
  }
  if (report.engineBenchmark.serialBaseline !== undefined) {
    const s = report.engineBenchmark.serialBaseline;
    lines.push(
      `| ${String(s.concurrency)} | ${s.mode} (同并发串行对照) | ${pctText(s.successRate)} | ${pctText(s.hashIntegrityRate)} | ${String(s.maxObservedParallelism)} | ${String(s.throughputTasksPerSec)} | ${String(s.eventsPerSec)} | ${String(s.latency.p50Ms)} | ${String(s.latency.p95Ms)} |`,
    );
  }
  lines.push("");

  return lines.join("\n");
}
