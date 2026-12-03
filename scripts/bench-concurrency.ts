import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

import {
  formatConcurrencyBenchmarkMarkdown,
  runEngineConcurrencyBenchmark,
  runSchedulingBaselineComparison,
  type FullConcurrencyBenchmarkReport,
} from "../src/templates/agentops/eval/concurrency-bench.js";
import { runHttpConcurrencyBenchmark } from "../src/server/concurrency-bench.js";

type CliArgs = {
  readonly mdPath: string;
  readonly jsonPath: string;
  readonly noWrite: boolean;
};

function parseCliArgs(argv: readonly string[]): CliArgs {
  let mdPath = "docs/benchmarks/concurrency-benchmark.md";
  let jsonPath = "artifacts/concurrency-bench.json";
  let noWrite = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-write") {
      noWrite = true;
    } else if (arg === "--md" && argv[i + 1] !== undefined) {
      mdPath = argv[i + 1]!;
      i += 1;
    } else if (arg === "--json" && argv[i + 1] !== undefined) {
      jsonPath = argv[i + 1]!;
      i += 1;
    }
  }
  return { mdPath, jsonPath, noWrite };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const env = {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCores: availableParallelism(),
  };

  process.stdout.write("[1/4] 运行调度策略对比（受控 40ms 节点耗时：parallel-dag vs serial vs single-agent）...\n");
  const schedulingWithIoDelay = await runSchedulingBaselineComparison({
    iterations: 15,
    warmup: 2,
    simulatedAgentDelayMs: 40,
  });

  process.stdout.write("[2/4] 运行纯引擎零延时调度开销基准...\n");
  const schedulingZeroDelay = await runSchedulingBaselineComparison({
    iterations: 20,
    warmup: 2,
    simulatedAgentDelayMs: 0,
  });

  process.stdout.write("[3/4] 运行全栈 HTTP 网关多并发压力测试（C = 1, 5, 10, 20, 50 + 拍板门竞态）...\n");
  const httpBenchmark = await runHttpConcurrencyBenchmark({
    concurrencyLevels: [1, 5, 10, 20, 50],
    requestsPerLevel: 50,
    collaboration: true,
    gateRaceConcurrency: 10,
  });

  process.stdout.write("[4/4] 运行共享 SQLite WAL 多会话并发调度压测（C = 1, 5, 10, 20 + serial 对照）...\n");
  const engineBenchmark = await runEngineConcurrencyBenchmark({
    concurrencyLevels: [1, 5, 10, 20],
    tasksPerLevel: 40,
    simulatedAgentDelayMs: 20,
    serialCompareConcurrency: 10,
  });

  const report: FullConcurrencyBenchmarkReport = {
    env,
    schedulingWithIoDelay,
    schedulingZeroDelay,
    httpBenchmark,
    engineBenchmark,
  };

  const markdown = formatConcurrencyBenchmarkMarkdown(report);
  process.stdout.write(`\n${markdown}\n`);

  if (!args.noWrite) {
    const resolvedMd = path.resolve(process.cwd(), args.mdPath);
    const resolvedJson = path.resolve(process.cwd(), args.jsonPath);
    mkdirSync(path.dirname(resolvedMd), { recursive: true });
    mkdirSync(path.dirname(resolvedJson), { recursive: true });
    writeFileSync(resolvedMd, `${markdown}\n`, "utf8");
    writeFileSync(resolvedJson, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`已写入 Markdown 报告：${resolvedMd}\n`);
    process.stdout.write(`已写入 JSON 原始数据：${resolvedJson}\n`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
