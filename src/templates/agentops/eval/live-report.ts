import { z } from "zod";

import { createCassetteLlm, type CassetteMode } from "../../../engine/llm/cassette.js";
import { createToolRegistry } from "../../../engine/tools/registry.js";
import {
  basePromptHash,
  createShopRegistry,
  FORECAST_TOOL,
  PRICER_ID,
  PRICER_V1,
  registerPricerPatch,
} from "../../simshop/agents.js";
import type { LiveLlm } from "../llm.js";
import { defaultProductOrchestrator } from "../orchestrator.js";
import type { AgentRun } from "../types.js";
import { BENCHMARK_CASES, BENCHMARK_DATASET_HASH } from "./dataset.js";
import {
  BUDGET_CEILING,
  countToolCalls,
  observeRun,
  runCampaignEvaluation,
  scoreCase,
  sumRunUsage,
  topologyConfig,
  type CaseDetail,
  type CaseScore,
} from "./harness.js";
import { ALL_TOPOLOGIES, type BenchmarkCase, type CampaignEvalResult, type TopologyName } from "./types.js";

export type GuardrailRetryCategory =
  | "numeric-hallucination"
  | "schema-json"
  | "copy-compliance"
  | "timeout-or-budget"
  | "other";

export type GuardrailInterceptionCounts = {
  readonly numericHallucination: number;
  readonly schemaJson: number;
  readonly copyCompliance: number;
  readonly timeoutOrBudget: number;
  readonly other: number;
};

export type RunGuardrailTelemetry = {
  readonly llmMode: "rule" | "live" | "fallback";
  readonly fallbackTriggered: boolean;
  readonly budgetStopped: boolean;
  readonly retryCount: number;
  readonly interceptions: GuardrailInterceptionCounts;
  readonly deliberationNodesTotal: number;
  readonly deliberationNodesRetried: number;
  readonly deliberationNodesRecovered: number;
  readonly deliberationNodesFailed: number;
  readonly copyRetried: boolean;
  readonly copyRecovered: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly toolCalls: number;
};

export type LiveCaseReport = {
  readonly detail: CaseDetail;
  readonly score: CaseScore;
  readonly telemetry: RunGuardrailTelemetry;
};

export type LiveTopologyReport = {
  readonly topology: TopologyName;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly passRate: number;
  readonly missedRiskRate: number;
  readonly groundlessRate: number;
  readonly correctRefusalRate: number;
  readonly p50LatencyMs: number;
  readonly p90LatencyMs: number;
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalTokens: number;
  readonly totalToolCalls: number;
  readonly liveRuns: number;
  readonly fallbackRuns: number;
  readonly ruleRuns: number;
  readonly fallbackRate: number;
  readonly budgetStoppedRuns: number;
  readonly totalRetries: number;
  readonly retriedUnits: number;
  readonly recoveredUnits: number;
  readonly selfHealingRate: number | null;
  readonly interceptions: GuardrailInterceptionCounts;
  readonly unmatchedConditions: readonly string[];
};

export type PromptEvolutionScenarioDiff = {
  readonly scenario: "spring" | "supplycut" | "pricewar";
  readonly ruleProfitCents: number;
  readonly singleAgentProfitCents: number;
  readonly collabNoReviewProfitCents: number;
  readonly collabWithReviewProfitCents: number;
  readonly collabWithReviewFinalCashCents: number;
  readonly collabWithReviewMissed: number;
  readonly versionUpgradeCount: number;
  readonly attribution: string;
};

export type PromptEvolutionEvidence = {
  readonly agentId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly fromPromptHash: string;
  readonly toPromptHash: string;
  readonly baseRuleSummary: string;
  readonly patchNote: string;
  readonly patchText: string;
  readonly triggerCondition: string;
  readonly scenarioComparisons: readonly PromptEvolutionScenarioDiff[];
};

export type LiveTelemetryEvaluationOptions = {
  readonly topologies?: readonly TopologyName[];
  readonly cases?: readonly BenchmarkCase[];
  readonly live: LiveLlm | null;
  readonly cassettePath?: string;
  readonly cassetteMode?: CassetteMode;
  readonly modelLabel?: string;
};

export type LiveEvaluationReport = {
  readonly timestamp: string;
  readonly executionMode: "live" | "cassette-replay" | "offline-rule";
  readonly model: string | null;
  readonly cassettePath: string | null;
  readonly datasetHash: string;
  readonly budgetCeiling: typeof BUDGET_CEILING;
  readonly topologies: readonly LiveTopologyReport[];
  readonly cases: readonly LiveCaseReport[];
  readonly promptEvolution: PromptEvolutionEvidence;
};

/**
 * 将 `review.retrying` / `review.failed` / `llm.retrying` / `llm.fallback` 事件归类为结构化护栏原因。
 */
export function classifyRetryReason(detail: string): GuardrailRetryCategory {
  if (/数值|evidenceRef|定性权衡|assertNoInventedNumbers/i.test(detail)) {
    return "numeric-hallucination";
  }
  if (
    /JSON|结构校验|字段|推荐必须引用|candidateId|parse|too_big|too_small|invalid_type|unrecognized_keys|expected array|expected string/i.test(
      detail,
    )
  ) {
    return "schema-json";
  }
  if (/字限制|风险词|标题/i.test(detail)) {
    return "copy-compliance";
  }
  if (/timeout|超时|budget|上限|熔断/i.test(detail)) {
    return "timeout-or-budget";
  }
  return "other";
}

function emptyInterceptions(): {
  numericHallucination: number;
  schemaJson: number;
  copyCompliance: number;
  timeoutOrBudget: number;
  other: number;
} {
  return {
    numericHallucination: 0,
    schemaJson: 0,
    copyCompliance: 0,
    timeoutOrBudget: 0,
    other: 0,
  };
}

function bumpInterception(
  counts: ReturnType<typeof emptyInterceptions>,
  category: GuardrailRetryCategory,
): void {
  switch (category) {
    case "numeric-hallucination":
      counts.numericHallucination += 1;
      break;
    case "schema-json":
      counts.schemaJson += 1;
      break;
    case "copy-compliance":
      counts.copyCompliance += 1;
      break;
    case "timeout-or-budget":
      counts.timeoutOrBudget += 1;
      break;
    case "other":
      counts.other += 1;
      break;
  }
}

/**
 * 从单次 `AgentRun` 中抽取 LLM 模式、护栏拦截次数与自愈重试遥测指标。
 */
export function extractRunGuardrailTelemetry(run: AgentRun): RunGuardrailTelemetry {
  const interceptions = emptyInterceptions();
  let retryCount = 0;
  let hasCopyRetry = false;
  let hasCopyCompleted = false;
  let hasFallbackEvent = false;
  let hasBudgetEvent = false;

  for (const event of run.events) {
    if (event.type === "review.retrying" || event.type === "llm.retrying") {
      retryCount += 1;
      if (event.type === "llm.retrying") hasCopyRetry = true;
      bumpInterception(interceptions, classifyRetryReason(event.detail));
    } else if (event.type === "review.failed" || event.type === "llm.fallback") {
      if (event.type === "llm.fallback") hasFallbackEvent = true;
      bumpInterception(interceptions, classifyRetryReason(event.detail));
    } else if (event.type === "llm.completed") {
      hasCopyCompleted = true;
    } else if (event.type === "budget.exceeded") {
      hasBudgetEvent = true;
    }
  }

  const delibNodes = run.artifacts.deliberation?.nodes ?? [];
  const deliberationNodesTotal = delibNodes.length;
  const deliberationNodesRetried = delibNodes.filter((node) => node.attempts > 1).length;
  const deliberationNodesRecovered = delibNodes.filter(
    (node) => node.attempts > 1 && node.status === "completed",
  ).length;
  const deliberationNodesFailed = delibNodes.filter((node) => node.status === "failed").length;

  const copyRecovered = hasCopyRetry && hasCopyCompleted && run.llm.mode === "live";
  const usage = sumRunUsage(run);

  return {
    llmMode: run.llm.mode,
    fallbackTriggered: run.llm.mode === "fallback" || hasFallbackEvent,
    budgetStopped: run.status === "stopped" || hasBudgetEvent,
    retryCount,
    interceptions,
    deliberationNodesTotal,
    deliberationNodesRetried,
    deliberationNodesRecovered,
    deliberationNodesFailed,
    copyRetried: hasCopyRetry,
    copyRecovered,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    toolCalls: countToolCalls(run),
  };
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.floor(sorted.length * fraction)] ?? 0;
}

function resolveRunnerLive(options: LiveTelemetryEvaluationOptions): LiveLlm | null {
  if (options.cassettePath !== undefined && options.cassetteMode !== undefined) {
    if (options.cassetteMode === "record" && options.live === null) {
      throw new Error("Cassette record 模式需要提供有效 LiveLlm");
    }
    const client = createCassetteLlm({
      path: options.cassettePath,
      mode: options.cassetteMode,
      ...(options.live ? { inner: options.live.client } : {}),
    });
    return {
      model: options.live?.model ?? options.modelLabel ?? "cassette-replay",
      baseUrl: options.live?.baseUrl ?? "cassette://replay",
      client,
    };
  }
  return options.live;
}

/**
 * 在冻结基准集上运行多拓扑对比评测，采集通过率、Token、工具调用与防幻觉自愈统计。
 */
export async function runLiveTelemetryEvaluation(
  options: LiveTelemetryEvaluationOptions,
  campaignSeed = 7,
): Promise<LiveEvaluationReport> {
  const topologies = options.topologies ?? ALL_TOPOLOGIES;
  const cases = options.cases ?? BENCHMARK_CASES;
  const effectiveLive = resolveRunnerLive(options);
  const executionMode: LiveEvaluationReport["executionMode"] =
    options.cassetteMode === "replay"
      ? "cassette-replay"
      : effectiveLive !== null
        ? "live"
        : "offline-rule";

  const topologyReports: LiveTopologyReport[] = [];
  const allCaseReports: LiveCaseReport[] = [];

  for (const topology of topologies) {
    const config = topologyConfig(topology);
    const liveForTopology = config.useLive ? effectiveLive : null;
    const reportsForTopology: LiveCaseReport[] = [];

    for (const benchmarkCase of cases) {
      const started = Date.now();
      const run = await defaultProductOrchestrator.start(
        {
          id: `live-eval-${topology}-${benchmarkCase.id}`,
          taskText: benchmarkCase.taskText,
          autoApprove: true,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          live: liveForTopology,
          options: {
            collaboration: config.collaboration,
            modelReview: config.modelReview,
            strictEvidence: true,
            singleAgent: config.singleAgent,
            economicLoop: config.economicLoop,
            budgetCeiling: BUDGET_CEILING,
          },
        },
      );
      const elapsedMs = Date.now() - started;

      const observation = observeRun(run);
      const score = scoreCase(benchmarkCase.expectations, observation);
      const telemetry = extractRunGuardrailTelemetry(run);
      const tokens = telemetry.promptTokens + telemetry.completionTokens;

      const detail: CaseDetail = {
        caseId: benchmarkCase.id,
        topology,
        pass: score.unmatched.length === 0,
        outcome: observation.outcome,
        elapsedMs,
        tokens,
        unmatched: score.unmatched,
        collaborationPresent: run.artifacts.collaboration !== undefined,
        modelReviewPresent:
          run.workflow.nodes.some((node) => node.id === "model-review") ||
          run.artifacts.deliberation !== undefined,
      };
      const entry: LiveCaseReport = { detail, score, telemetry };
      reportsForTopology.push(entry);
      allCaseReports.push(entry);
    }

    const totalCases = reportsForTopology.length;
    const passedCases = reportsForTopology.filter((r) => r.detail.pass).length;
    const missedCases = reportsForTopology.filter((r) => r.score.missedRisks > 0).length;
    const groundlessCases = reportsForTopology.filter((r) => r.score.groundlessClaims > 0).length;
    const eligible = reportsForTopology.filter((r) => r.score.refusalEligible);
    const correctRefusals = eligible.filter((r) => r.score.refusalCorrect).length;
    const latencies = reportsForTopology.map((r) => r.detail.elapsedMs).sort((a, b) => a - b);

    const interceptions = emptyInterceptions();
    let liveRuns = 0;
    let fallbackRuns = 0;
    let ruleRuns = 0;
    let budgetStoppedRuns = 0;
    let totalRetries = 0;
    let retriedUnits = 0;
    let recoveredUnits = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalToolCalls = 0;
    const unmatchedConditions: string[] = [];

    for (const item of reportsForTopology) {
      const t = item.telemetry;
      if (t.llmMode === "live") liveRuns += 1;
      else if (t.llmMode === "fallback") fallbackRuns += 1;
      else ruleRuns += 1;

      if (t.budgetStopped) budgetStoppedRuns += 1;
      totalRetries += t.retryCount;
      retriedUnits += t.deliberationNodesRetried + (t.copyRetried ? 1 : 0);
      recoveredUnits += t.deliberationNodesRecovered + (t.copyRecovered ? 1 : 0);
      totalPromptTokens += t.promptTokens;
      totalCompletionTokens += t.completionTokens;
      totalToolCalls += t.toolCalls;

      interceptions.numericHallucination += t.interceptions.numericHallucination;
      interceptions.schemaJson += t.interceptions.schemaJson;
      interceptions.copyCompliance += t.interceptions.copyCompliance;
      interceptions.timeoutOrBudget += t.interceptions.timeoutOrBudget;
      interceptions.other += t.interceptions.other;

      for (const reason of item.detail.unmatched) {
        unmatchedConditions.push(`[${item.detail.caseId}] ${reason}`);
      }
    }

    topologyReports.push({
      topology,
      totalCases,
      passedCases,
      passRate: totalCases === 0 ? 0 : passedCases / totalCases,
      missedRiskRate: totalCases === 0 ? 0 : missedCases / totalCases,
      groundlessRate: totalCases === 0 ? 0 : groundlessCases / totalCases,
      correctRefusalRate: eligible.length === 0 ? 1 : correctRefusals / eligible.length,
      p50LatencyMs: percentile(latencies, 0.5),
      p90LatencyMs: percentile(latencies, 0.9),
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens: totalPromptTokens + totalCompletionTokens,
      totalToolCalls,
      liveRuns,
      fallbackRuns,
      ruleRuns,
      fallbackRate: totalCases === 0 ? 0 : fallbackRuns / totalCases,
      budgetStoppedRuns,
      totalRetries,
      retriedUnits,
      recoveredUnits,
      selfHealingRate: retriedUnits === 0 ? null : recoveredUnits / retriedUnits,
      interceptions,
      unmatchedConditions,
    });
  }

  const promptEvolution = await collectPromptEvolutionEvidence(campaignSeed);

  return {
    timestamp: new Date().toISOString(),
    executionMode,
    model: effectiveLive?.model ?? null,
    cassettePath: options.cassettePath ?? null,
    datasetHash: BENCHMARK_DATASET_HASH,
    budgetCeiling: BUDGET_CEILING,
    topologies: topologyReports,
    cases: allCaseReports,
    promptEvolution,
  };
}

/**
 * 采集跨回合 Prompt 自适应优化（pricer@1.0.0 → 1.0.1）的真实哈希 Diff 与三场景收益对比。
 */
export async function collectPromptEvolutionEvidence(seed = 7): Promise<PromptEvolutionEvidence> {
  const tools = createToolRegistry();
  tools.register(
    {
      name: FORECAST_TOOL,
      effect: "sandbox",
      input: z.strictObject({}),
      output: z.strictObject({ p50: z.number().int() }),
      transport: { kind: "inproc" },
    },
    () => ({ p50: 0 }),
  );
  const { registry, specs } = createShopRegistry(tools);
  const baseSpec = registry.get(PRICER_ID, PRICER_V1);
  if (baseSpec === undefined) {
    throw new Error("pricer@1.0.0 is missing from shop registry");
  }
  const fromPromptHash = basePromptHash(baseSpec);
  const patchText = "keep a backup supplier when the primary cannot deliver";
  const patchNote = "round 1 kept orders inside visible capacity";
  const upgraded = registerPricerPatch({ registry, specs, patch: patchText });
  if (upgraded === null) {
    throw new Error("failed to register pricer@1.0.1 patch");
  }
  const toPromptHash = registry.recordedPromptHash(upgraded.id, upgraded.version);

  const campaign: CampaignEvalResult = await runCampaignEvaluation({
    scenarios: ["spring", "supplycut", "pricewar"],
    seed,
  });

  const scenarioComparisons: PromptEvolutionScenarioDiff[] = (
    ["spring", "supplycut", "pricewar"] as const
  ).map((scenario) => {
    const byTopology = (topo: TopologyName) =>
      campaign.runs.find((run) => run.scenario === scenario && run.topology === topo);
    const ruleRun = byTopology("rule");
    const singleRun = byTopology("single-agent");
    const noRevRun = byTopology("collab-no-review");
    const withRevRun = byTopology("collab-with-review");

    return {
      scenario,
      ruleProfitCents: ruleRun?.totalProfitCents ?? 0,
      singleAgentProfitCents: singleRun?.totalProfitCents ?? 0,
      collabNoReviewProfitCents: noRevRun?.totalProfitCents ?? 0,
      collabWithReviewProfitCents: withRevRun?.totalProfitCents ?? 0,
      collabWithReviewFinalCashCents: withRevRun?.finalCashCents ?? 0,
      collabWithReviewMissed: withRevRun?.totalMissed ?? 0,
      versionUpgradeCount: withRevRun?.versionUpgradeCount ?? 0,
      attribution: withRevRun?.attribution ?? "",
    };
  });

  return {
    agentId: PRICER_ID,
    fromVersion: PRICER_V1,
    toVersion: upgraded.version,
    fromPromptHash,
    toPromptHash,
    baseRuleSummary: "初始版本 v1.0.0：按固定规则与当期可见目录定价，未携带跨回合复盘记忆补丁",
    patchNote,
    patchText,
    triggerCondition: "第 1 回合不可逆结算后，reflect 节点读取真实成交与预测误差生成策略补丁，并通过 registerPromptVersion() 热升级注入第 2~8 回合",
    scenarioComparisons,
  };
}

function pctText(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function yuanText(cents: number): string {
  const sign = cents > 0 ? "+" : cents < 0 ? "-" : "";
  return `${sign}¥${(Math.abs(cents) / 100).toFixed(2)}`;
}

/**
 * 格式化真模型消融、护栏拦截统计与 Prompt 热升级报告为中文 Markdown。
 */
export function formatLiveEvaluationMarkdown(report: LiveEvaluationReport): string {
  const lines: string[] = [];
  lines.push("# AgentOps Harness 模型消融评测、防幻觉自愈与 Prompt 优化报告");
  lines.push("");
  lines.push(`- 实测时间：${report.timestamp}`);
  lines.push(`- 执行模式：\`${report.executionMode}\`（模型：\`${report.model ?? "无（纯离线规则路径）"}\`）`);
  if (report.cassettePath !== null) {
    lines.push(`- Cassette 录制/回放载体：\`${report.cassettePath}\`（仅存储 Prompt 哈希键与脱敏响应，不含 API Key）`);
  }
  lines.push(`- 冻结基准数据集指纹：\`${report.datasetHash}\``);
  lines.push(
    `- 统一预算上限：\`maxTokens=${String(report.budgetCeiling.maxTokens)}\` · \`maxToolCalls=${String(report.budgetCeiling.maxToolCalls)}\` · \`timeoutMs=${String(report.budgetCeiling.timeoutMs)}\``,
  );
  lines.push("");

  lines.push("## 一、4 拓扑 12 案消融跑分总表");
  lines.push("");
  lines.push("| 编排拓扑 | 通过率 | 漏检率 | 无依据结论率 | 正确拒答率 | p50 (ms) | p90 (ms) | 总 Token (Prompt / Completion) | 工具调用 |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.topologies) {
    lines.push(
      `| \`${row.topology}\` | **${String(row.passedCases)}/${String(row.totalCases)} (${pctText(row.passRate)})** | ${pctText(row.missedRiskRate)} | ${pctText(row.groundlessRate)} | ${pctText(row.correctRefusalRate)} | ${String(row.p50LatencyMs)} | ${String(row.p90LatencyMs)} | ${String(row.totalTokens)} (${String(row.totalPromptTokens)} / ${String(row.totalCompletionTokens)}) | ${String(row.totalToolCalls)} |`,
    );
  }
  lines.push("");

  lines.push("## 二、防幻觉护栏拦截与自愈重试统计");
  lines.push("");
  lines.push("| 编排拓扑 | Live / Fallback / Rule | 预算熔断 | 总重试次数 | 数字幻觉拦截 | JSON/Schema 纠错 | 文案合规拦截 | 超时/API异常 | 自愈单元 (成功/触发) | 自愈率 |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const row of report.topologies) {
    const healText = row.selfHealingRate === null ? "未触发重试" : pctText(row.selfHealingRate);
    const otherOrTimeout = row.interceptions.timeoutOrBudget + row.interceptions.other;
    lines.push(
      `| \`${row.topology}\` | ${String(row.liveRuns)} / ${String(row.fallbackRuns)} / ${String(row.ruleRuns)} | ${String(row.budgetStoppedRuns)} | ${String(row.totalRetries)} | ${String(row.interceptions.numericHallucination)} | ${String(row.interceptions.schemaJson)} | ${String(row.interceptions.copyCompliance)} | ${String(otherOrTimeout)} | ${String(row.recoveredUnits)} / ${String(row.retriedUnits)} | ${healText} |`,
    );
  }
  lines.push("");

  const evo = report.promptEvolution;
  lines.push("## 三、Prompt 自适应优化演进实证（`pricer@1.0.0 → 1.0.1`）");
  lines.push("");
  lines.push(`- **演进对象**：\`${evo.agentId}\`（\`${evo.fromVersion}\` → \`${evo.toVersion}\`）`);
  lines.push(`- **基准状态（\`${evo.fromVersion}\`）**：\`promptHash=${evo.fromPromptHash}\` —— ${evo.baseRuleSummary}`);
  lines.push(`- **升级状态（\`${evo.toVersion}\`）**：\`promptHash=${evo.toPromptHash}\``);
  lines.push(`- **复盘触发与补丁 Diff**：${evo.triggerCondition}；生成反思 \`note="${evo.patchNote}"\` 与策略补丁 \`+ "${evo.patchText}"\``);
  lines.push("");
  lines.push("| 8回合动态场景 | `rule` 利润 | `single-agent` 利润 | `collab-no-review` 利润 | `collab-with-review` (含热升级) 利润 | 期末现金 | 缺货件数 | 关键归因 |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |");
  for (const sc of evo.scenarioComparisons) {
    lines.push(
      `| \`${sc.scenario}\` | ${yuanText(sc.ruleProfitCents)} | ${yuanText(sc.singleAgentProfitCents)} | ${yuanText(sc.collabNoReviewProfitCents)} | **${yuanText(sc.collabWithReviewProfitCents)}** | ¥${(sc.collabWithReviewFinalCashCents / 100).toFixed(2)} | ${String(sc.collabWithReviewMissed)} | ${sc.attribution} |`,
    );
  }
  lines.push("");

  lines.push("## 四、逐案明细与未匹配归因");
  lines.push("");
  lines.push("| 用例 ID | 拓扑 | 结果 | 判定 | 耗时 (ms) | Tokens | LLM 模式 | 重试次数 | 未匹配说明 |");
  lines.push("| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |");
  for (const item of report.cases) {
    lines.push(
      `| \`${item.detail.caseId}\` | \`${item.detail.topology}\` | ${item.detail.pass ? "通过" : "未通过"} | \`${item.detail.outcome}\` | ${String(item.detail.elapsedMs)} | ${String(item.detail.tokens)} | \`${item.telemetry.llmMode}\` | ${String(item.telemetry.retryCount)} | ${item.detail.unmatched.length === 0 ? "无" : item.detail.unmatched.join("；")} |`,
    );
  }
  lines.push("");

  return lines.join("\n");
}
