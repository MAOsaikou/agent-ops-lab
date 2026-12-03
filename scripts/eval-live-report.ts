import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { CassetteMode } from "../src/engine/llm/cassette.js";
import { createOpenAiCompatibleLlm } from "../src/engine/llm/openai-compatible.js";
import { openLlmSettingsStore } from "../src/server/llm-settings.js";
import { BENCHMARK_CASES } from "../src/templates/agentops/eval/dataset.js";
import {
  formatLiveEvaluationMarkdown,
  runLiveTelemetryEvaluation,
} from "../src/templates/agentops/eval/live-report.js";
import { ALL_TOPOLOGIES } from "../src/templates/agentops/eval/types.js";
import { llmConfigFromEnv, type LiveLlm } from "../src/templates/agentops/llm.js";

type CliOptions = {
  readonly model?: string;
  readonly baseUrl?: string;
  readonly cassettePath?: string;
  readonly cassetteMode?: CassetteMode;
  readonly limit?: number;
  readonly mdPath: string;
  readonly jsonPath: string;
  readonly noWrite: boolean;
  readonly allowOffline: boolean;
};

function parseCliOptions(argv: readonly string[]): CliOptions {
  let model: string | undefined;
  let baseUrl: string | undefined;
  let cassettePath: string | undefined;
  let cassetteMode: CassetteMode | undefined;
  let limit: number | undefined;
  let mdPath = "docs/benchmarks/live-llm-evaluation.md";
  let jsonPath = "artifacts/live-llm-evaluation.json";
  let noWrite = false;
  let allowOffline = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--no-write") {
      noWrite = true;
    } else if (arg === "--offline") {
      allowOffline = true;
    } else if (arg === "--model" && argv[i + 1] !== undefined) {
      model = argv[i + 1]!;
      i += 1;
    } else if (arg === "--base-url" && argv[i + 1] !== undefined) {
      baseUrl = argv[i + 1]!;
      i += 1;
    } else if (arg === "--record-cassette" && argv[i + 1] !== undefined) {
      cassettePath = argv[i + 1]!;
      cassetteMode = "record";
      i += 1;
    } else if (arg === "--replay-cassette" && argv[i + 1] !== undefined) {
      cassettePath = argv[i + 1]!;
      cassetteMode = "replay";
      i += 1;
    } else if (arg === "--limit" && argv[i + 1] !== undefined) {
      const parsed = Number(argv[i + 1]!);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
        throw new Error("--limit 必须是 1~12 之间的整数");
      }
      limit = parsed;
      i += 1;
    } else if (arg === "--md" && argv[i + 1] !== undefined) {
      mdPath = argv[i + 1]!;
      i += 1;
    } else if (arg === "--json" && argv[i + 1] !== undefined) {
      jsonPath = argv[i + 1]!;
      i += 1;
    } else {
      throw new Error(`无法识别的参数: ${arg}`);
    }
  }

  return {
    ...(model === undefined ? {} : { model }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(cassettePath === undefined ? {} : { cassettePath }),
    ...(cassetteMode === undefined ? {} : { cassetteMode }),
    ...(limit === undefined ? {} : { limit }),
    mdPath,
    jsonPath,
    noWrite,
    allowOffline,
  };
}

function resolveLiveClient(options: CliOptions): LiveLlm | null {
  if (options.cassetteMode === "replay") {
    return null;
  }

  const envWithDeepSeek: NodeJS.ProcessEnv = { ...process.env };
  if (!envWithDeepSeek["AGENTOPS_LLM_API_KEY"] && envWithDeepSeek["DEEPSEEK_API_KEY"]) {
    envWithDeepSeek["AGENTOPS_LLM_API_KEY"] = envWithDeepSeek["DEEPSEEK_API_KEY"];
  }
  if (options.model !== undefined) {
    envWithDeepSeek["AGENTOPS_LLM_MODEL"] = options.model;
  } else if (!envWithDeepSeek["AGENTOPS_LLM_MODEL"] && envWithDeepSeek["DEEPSEEK_API_KEY"]) {
    envWithDeepSeek["AGENTOPS_LLM_MODEL"] = "deepseek-chat";
  }
  if (options.baseUrl !== undefined) {
    envWithDeepSeek["AGENTOPS_LLM_BASE_URL"] = options.baseUrl;
  } else if (!envWithDeepSeek["AGENTOPS_LLM_BASE_URL"] && envWithDeepSeek["DEEPSEEK_API_KEY"]) {
    envWithDeepSeek["AGENTOPS_LLM_BASE_URL"] = "https://api.deepseek.com";
  }

  const fromEnv = llmConfigFromEnv(envWithDeepSeek);
  if (fromEnv !== null) {
    return fromEnv;
  }

  const settingsFile = path.join(process.cwd(), ".data", "llm-settings.json");
  const store = openLlmSettingsStore(settingsFile, envWithDeepSeek);
  const resolved = store.resolve();
  if (resolved !== null) {
    if ((options.model !== undefined || options.baseUrl !== undefined) && existsSync(settingsFile)) {
      const raw = JSON.parse(readFileSync(settingsFile, "utf8")) as { apiKey?: unknown };
      const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
      if (apiKey.length > 0) {
        const model = options.model ?? resolved.model;
        const baseUrl = options.baseUrl ?? resolved.baseUrl;
        return {
          model,
          baseUrl,
          client: createOpenAiCompatibleLlm({
            baseUrl,
            apiKey,
            model,
            fetch: (url, init) => fetch(url, init),
          }),
        };
      }
    }
    return resolved;
  }

  return null;
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  const live = resolveLiveClient(options);

  if (options.cassetteMode !== "replay" && live === null && !options.allowOffline) {
    throw new Error(
      "未检测到可用的 Live LLM 配置。请设置 DEEPSEEK_API_KEY / AGENTOPS_LLM_API_KEY，或使用 --replay-cassette / --offline 运行。",
    );
  }

  const cases = options.limit === undefined ? BENCHMARK_CASES : BENCHMARK_CASES.slice(0, options.limit);
  process.stdout.write(
    `启动评测：mode=${options.cassetteMode === "replay" ? "cassette-replay" : live !== null ? "live" : "offline-rule"}，model=${live?.model ?? options.model ?? "none"}，cases=${String(cases.length)}\n`,
  );

  const report = await runLiveTelemetryEvaluation({
    topologies: ALL_TOPOLOGIES,
    cases,
    live,
    ...(options.cassettePath === undefined ? {} : { cassettePath: options.cassettePath }),
    ...(options.cassetteMode === undefined ? {} : { cassetteMode: options.cassetteMode }),
    ...(options.model === undefined ? {} : { modelLabel: options.model }),
  });

  const markdown = formatLiveEvaluationMarkdown(report);
  process.stdout.write(`\n${markdown}\n`);

  if (!options.noWrite) {
    const resolvedMd = path.resolve(process.cwd(), options.mdPath);
    const resolvedJson = path.resolve(process.cwd(), options.jsonPath);
    mkdirSync(path.dirname(resolvedMd), { recursive: true });
    mkdirSync(path.dirname(resolvedJson), { recursive: true });
    writeFileSync(resolvedMd, `${markdown}\n`, "utf8");
    writeFileSync(resolvedJson, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`已写入报告：${resolvedMd}\n`);
    process.stdout.write(`已写入 JSON：${resolvedJson}\n`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
