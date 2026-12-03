import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import type { LlmClient } from "../src/engine/llm/client.js";
import { BENCHMARK_CASES } from "../src/templates/agentops/eval/dataset.js";
import {
  classifyRetryReason,
  collectPromptEvolutionEvidence,
  formatLiveEvaluationMarkdown,
  runLiveTelemetryEvaluation,
} from "../src/templates/agentops/eval/live-report.js";
import type { LiveLlm } from "../src/templates/agentops/llm.js";

function roleFromPrompt(prompt: string): "procurement-lead" | "pricing-lead" | "growth-operator" {
  if (prompt.includes("采购负责人")) return "procurement-lead";
  if (prompt.includes("定价参谋")) return "pricing-lead";
  return "growth-operator";
}

function createFaultInjectedLiveLlm(): LiveLlm {
  let injectedProposalFault = false;
  let injectedCopyFault = false;

  const client: LlmClient = {
    async complete(request) {
      if (request.nodeId === "copy") {
        if (!injectedCopyFault) {
          injectedCopyFault = true;
          return {
            text: JSON.stringify({
              titles: ["全网最低纯棉短袖"],
              bullets: ["透气耐洗", "日常百搭"],
            }),
            usage: { promptTokens: 42, completionTokens: 28 },
          };
        }
        return {
          text: JSON.stringify({
            titles: ["夏季纯棉宽松短袖女装上衣"],
            bullets: ["亲肤纯棉面料", "版型宽松透气"],
          }),
          usage: { promptTokens: 50, completionTokens: 32 },
        };
      }

      if (request.nodeId.startsWith("deliberation-proposal-")) {
        const role = roleFromPrompt(request.prompt);
        const ref = `${role}/profit`;
        if (!injectedProposalFault && request.attempt === 1) {
          injectedProposalFault = true;
          return {
            text: JSON.stringify({
              candidateId: "profit",
              summary: "稳价策略毛利达到55%，能够有效保本并覆盖退货损耗。",
              evidenceRefs: [ref],
              concerns: ["需关注周转周期"],
            }),
            usage: { promptTokens: 90, completionTokens: 45 },
          };
        }
        return {
          text: JSON.stringify({
            candidateId: "profit",
            summary: "稳价方案兼顾目标毛利与风险缓冲，悲观情景下现金回流更为稳健。",
            evidenceRefs: [ref],
            concerns: ["需持续关注周转与退货波动"],
          }),
          usage: { promptTokens: 95, completionTokens: 48 },
        };
      }

      if (request.nodeId.includes("challenge")) {
        return {
          text: JSON.stringify({ challenges: [] }),
          usage: { promptTokens: 70, completionTokens: 16 },
        };
      }

      return {
        text: JSON.stringify({
          action: "approve",
          candidateId: "profit",
          summary: "稳价方案满足保本红线与现金流缓冲要求，建议采用并留存风险提醒。",
          evidenceRefs: ["procurement-lead/profit"],
        }),
        usage: { promptTokens: 80, completionTokens: 36 },
      };
    },
  };

  return {
    model: "synthetic-fault-model",
    baseUrl: "https://synthetic.local/v1",
    client,
  };
}

test("classifyRetryReason categorizes guardrail failures accurately", () => {
  expect(classifyRetryReason("summary 不得包含数值（禁止直接写数字）")).toBe("numeric-hallucination");
  expect(classifyRetryReason("输出必须是一个完整 JSON 对象")).toBe("schema-json");
  expect(
    classifyRetryReason(
      '[{"origin":"array","code":"too_big","maximum":3,"inclusive":true,"path":["concerns"],"message":"Too big: expected array to have <=3 items"}]',
    ),
  ).toBe("schema-json");
  expect(classifyRetryReason("Invalid input: too_small expected string to have >=8 characters")).toBe("schema-json");
  expect(classifyRetryReason("Zod error: invalid_type, expected array")).toBe("schema-json");
  expect(classifyRetryReason("Unrecognized key(s) in object: unrecognized_keys")).toBe("schema-json");
  expect(classifyRetryReason("输出包含风险词「全网最低」")).toBe("copy-compliance");
  expect(classifyRetryReason("Token 用量超过 maxTokens 上限")).toBe("timeout-or-budget");
  expect(classifyRetryReason("未知上游网关波动")).toBe("other");
});

test("runLiveTelemetryEvaluation captures self-healing retries, token usage, and cassette replay", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "agentops-live-report-"));
  const cassettePath = path.join(tmpDir, "eval-cassette.json");
  const secretToken = "sk-never-leak-secret-123456";
  const cases = [BENCHMARK_CASES[0]!];
  const faultLive = createFaultInjectedLiveLlm();

  try {
    const recorded = await runLiveTelemetryEvaluation({
      topologies: ["rule", "collab-with-review"],
      cases,
      live: faultLive,
      cassettePath,
      cassetteMode: "record",
    });

    expect(recorded.executionMode).toBe("live");
    const withReview = recorded.topologies.find((t) => t.topology === "collab-with-review");
    expect(withReview).toBeDefined();
    expect(withReview?.passedCases).toBe(1);
    expect(withReview?.liveRuns).toBe(1);
    expect(withReview?.totalTokens).toBeGreaterThan(0);
    expect(withReview?.interceptions.numericHallucination).toBeGreaterThanOrEqual(1);
    expect(withReview?.interceptions.copyCompliance).toBeGreaterThanOrEqual(1);
    expect(withReview?.retriedUnits).toBeGreaterThanOrEqual(2);
    expect(withReview?.recoveredUnits).toBeGreaterThanOrEqual(2);
    expect(withReview?.selfHealingRate).toBe(1);

    const cassetteText = readFileSync(cassettePath, "utf8");
    expect(cassetteText).not.toContain(secretToken);

    const replayed = await runLiveTelemetryEvaluation({
      topologies: ["rule", "collab-with-review"],
      cases,
      live: null,
      cassettePath,
      cassetteMode: "replay",
      modelLabel: "synthetic-fault-model",
    });

    expect(replayed.executionMode).toBe("cassette-replay");
    const replayWithReview = replayed.topologies.find((t) => t.topology === "collab-with-review");
    expect(replayWithReview?.passedCases).toBe(withReview?.passedCases);
    expect(replayWithReview?.totalTokens).toBe(withReview?.totalTokens);
    expect(replayWithReview?.interceptions).toEqual(withReview?.interceptions);

    const markdown = formatLiveEvaluationMarkdown(replayed);
    expect(markdown).toContain("4 拓扑 12 案消融跑分总表");
    expect(markdown).toContain("防幻觉护栏拦截与自愈重试统计");
    expect(markdown).toContain("pricer@1.0.0 → 1.0.1");
    expect(markdown).toContain("逐案明细与未匹配归因");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("collectPromptEvolutionEvidence outputs distinct prompt hashes and 3-scenario comparison", async () => {
  const evidence = await collectPromptEvolutionEvidence(7);
  expect(evidence.agentId).toBe("pricer");
  expect(evidence.fromVersion).toBe("1.0.0");
  expect(evidence.toVersion).toBe("1.0.1");
  expect(evidence.fromPromptHash).toMatch(/^[0-9a-f]{64}$/);
  expect(evidence.toPromptHash).toMatch(/^[0-9a-f]{64}$/);
  expect(evidence.fromPromptHash).not.toBe(evidence.toPromptHash);
  expect(evidence.scenarioComparisons).toHaveLength(3);

  const supplycut = evidence.scenarioComparisons.find((item) => item.scenario === "supplycut");
  expect(supplycut?.collabWithReviewProfitCents).toBeGreaterThan(supplycut?.ruleProfitCents ?? 0);
  expect(supplycut?.versionUpgradeCount).toBe(1);
});
