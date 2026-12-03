import type {
  RunEvent,
  RunStatus,
  WorkflowDocument,
  WorkflowNode,
} from "../../../src/templates/agentops/types.js";

const COLLAB_WORKFLOW_ID = "product-launch-review.v2";
const COLLAB_WORKFLOW_TITLE = "商品上架可行性评审（多方会签质询版）";
const DEFAULT_WORKFLOW_ID = "product-launch-review";
const DEFAULT_WORKFLOW_TITLE = "商品上架可行性评审";

export type DagNodeStatus =
  | "pending"
  | "running"
  | "awaiting"
  | "done"
  | "failed"
  | "skipped";

export type DagLayoutNode = {
  readonly id: string;
  readonly kind: WorkflowNode["kind"];
  readonly label: string;
  readonly shortLabel: string;
  readonly col: number;
  readonly row: number;
  readonly dependsOn: readonly string[];
  readonly isLoopBranch?: boolean;
};

export type DagEdge = {
  readonly from: string;
  readonly to: string;
  readonly kind: "normal" | "loop" | "condition-false";
};

export type DagLayoutSpec = {
  readonly workflowId: string;
  readonly title: string;
  readonly cols: number;
  readonly rows: number;
  readonly nodes: readonly DagLayoutNode[];
  readonly edges: readonly DagEdge[];
};

export type DagNodeState = {
  readonly id: string;
  readonly status: DagNodeStatus;
  readonly eventCount: number;
  readonly retryCount: number;
  readonly lastAgentId: string | null;
  readonly lastTitle: string | null;
  readonly lastDetail: string | null;
  readonly events: readonly RunEvent[];
};

export type DagExecutionSummary = {
  readonly layout: DagLayoutSpec;
  readonly nodeStates: Readonly<Record<string, DagNodeState>>;
  readonly totalNodes: number;
  readonly doneCount: number;
  readonly runningCount: number;
  readonly awaitingCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly loopIterations: number;
  readonly activeNodeId: string | null;
};

const COLLAB_LAYOUT: DagLayoutSpec = {
  workflowId: COLLAB_WORKFLOW_ID,
  title: COLLAB_WORKFLOW_TITLE,
  cols: 14,
  rows: 3,
  nodes: [
    { id: "plan", kind: "agent", label: "拆任务与验收标准", shortLabel: "规划拆分", col: 0, row: 1, dependsOn: [] },
    { id: "research", kind: "agent", label: "商品信息与证据提取", shortLabel: "证据提取", col: 1, row: 1, dependsOn: ["plan"] },
    { id: "account", kind: "agent", label: "单件成本与保本价", shortLabel: "成本会计", col: 2, row: 1, dependsOn: ["research"] },
    { id: "market", kind: "agent", label: "三套报价与沙盘", shortLabel: "市场报价", col: 3, row: 1, dependsOn: ["account"] },
    { id: "challenge-procurement-lead", kind: "agent", label: "采购成本与需求压力", shortLabel: "采购质询", col: 4, row: 0, dependsOn: ["market"] },
    { id: "challenge-pricing-lead", kind: "agent", label: "目标毛利与底线复核", shortLabel: "定价质询", col: 4, row: 1, dependsOn: ["market"] },
    { id: "challenge-growth-operator", kind: "agent", label: "投流放量与现金压力", shortLabel: "增长质询", col: 4, row: 2, dependsOn: ["market"] },
    { id: "challenge-response", kind: "tool", label: "报价责任人逐项回应", shortLabel: "逐项回应", col: 5, row: 1, dependsOn: ["challenge-procurement-lead", "challenge-pricing-lead", "challenge-growth-operator"] },
    { id: "challenge", kind: "agent", label: "主席汇总裁决对照", shortLabel: "主席裁决", col: 6, row: 1, dependsOn: ["challenge-response"] },
    { id: "risk", kind: "agent", label: "独立风控与质询验证", shortLabel: "独立风控", col: 7, row: 1, dependsOn: ["challenge"] },
    { id: "risk-gate", kind: "condition", label: "验证是否通过？", shortLabel: "风控门", col: 8, row: 1, dependsOn: ["risk"] },
    { id: "adjust-loop", kind: "loop", label: "定向修正报价重签", shortLabel: "修正环", col: 8, row: 2, dependsOn: ["risk-gate"], isLoopBranch: true },
    { id: "copy", kind: "agent", label: "生成可兑现上架文案", shortLabel: "合规文案", col: 9, row: 1, dependsOn: ["risk-gate"] },
    { id: "approval", kind: "humanGate", label: "掌柜人工拍板门", shortLabel: "掌柜拍板", col: 10, row: 1, dependsOn: ["copy"] },
    { id: "report", kind: "agent", label: "生成可复核决策报告", shortLabel: "审计报告", col: 11, row: 1, dependsOn: ["approval"] },
    { id: "final-check", kind: "verify", label: "四级最终一致性检查", shortLabel: "四级验签", col: 12, row: 1, dependsOn: ["report"] },
    { id: "seal", kind: "commit", label: "封存事件链与指纹", shortLabel: "SHA-256封存", col: 13, row: 1, dependsOn: ["final-check"] },
  ],
  edges: [
    { from: "plan", to: "research", kind: "normal" },
    { from: "research", to: "account", kind: "normal" },
    { from: "account", to: "market", kind: "normal" },
    { from: "market", to: "challenge-procurement-lead", kind: "normal" },
    { from: "market", to: "challenge-pricing-lead", kind: "normal" },
    { from: "market", to: "challenge-growth-operator", kind: "normal" },
    { from: "challenge-procurement-lead", to: "challenge-response", kind: "normal" },
    { from: "challenge-pricing-lead", to: "challenge-response", kind: "normal" },
    { from: "challenge-growth-operator", to: "challenge-response", kind: "normal" },
    { from: "challenge-response", to: "challenge", kind: "normal" },
    { from: "challenge", to: "risk", kind: "normal" },
    { from: "risk", to: "risk-gate", kind: "normal" },
    { from: "risk-gate", to: "copy", kind: "normal" },
    { from: "risk-gate", to: "adjust-loop", kind: "condition-false" },
    { from: "adjust-loop", to: "market", kind: "loop" },
    { from: "copy", to: "approval", kind: "normal" },
    { from: "approval", to: "report", kind: "normal" },
    { from: "report", to: "final-check", kind: "normal" },
    { from: "final-check", to: "seal", kind: "normal" },
  ],
};

const DEFAULT_LAYOUT: DagLayoutSpec = {
  workflowId: DEFAULT_WORKFLOW_ID,
  title: DEFAULT_WORKFLOW_TITLE,
  cols: 11,
  rows: 3,
  nodes: [
    { id: "plan", kind: "agent", label: "拆任务与验收标准", shortLabel: "规划拆分", col: 0, row: 1, dependsOn: [] },
    { id: "research", kind: "agent", label: "商品信息与证据提取", shortLabel: "证据提取", col: 1, row: 1, dependsOn: ["plan"] },
    { id: "parallel-analysis", kind: "parallel", label: "成本与市场并行扇出", shortLabel: "并行扇出", col: 2, row: 1, dependsOn: ["research"] },
    { id: "account", kind: "agent", label: "成本会计核算", shortLabel: "成本会计", col: 3, row: 0, dependsOn: ["parallel-analysis"] },
    { id: "market", kind: "agent", label: "市场分析与情景模拟", shortLabel: "市场报价", col: 3, row: 2, dependsOn: ["parallel-analysis"] },
    { id: "risk", kind: "agent", label: "独立风控与交叉验证", shortLabel: "独立风控", col: 4, row: 1, dependsOn: ["account", "market"] },
    { id: "risk-gate", kind: "condition", label: "验证是否通过？", shortLabel: "风控门", col: 5, row: 1, dependsOn: ["risk"] },
    { id: "adjust-loop", kind: "loop", label: "修正假设并重新验证", shortLabel: "修正环", col: 5, row: 2, dependsOn: ["risk-gate"], isLoopBranch: true },
    { id: "copy", kind: "agent", label: "生成可兑现上架文案", shortLabel: "合规文案", col: 6, row: 1, dependsOn: ["risk-gate"] },
    { id: "approval", kind: "humanGate", label: "掌柜确认风险与方案", shortLabel: "掌柜拍板", col: 7, row: 1, dependsOn: ["copy"] },
    { id: "report", kind: "agent", label: "生成可复核决策报告", shortLabel: "审计报告", col: 8, row: 1, dependsOn: ["approval"] },
    { id: "final-check", kind: "verify", label: "最终一致性检查", shortLabel: "四级验签", col: 9, row: 1, dependsOn: ["report"] },
    { id: "seal", kind: "commit", label: "封存事件链与指纹", shortLabel: "SHA-256封存", col: 10, row: 1, dependsOn: ["final-check"] },
  ],
  edges: [
    { from: "plan", to: "research", kind: "normal" },
    { from: "research", to: "parallel-analysis", kind: "normal" },
    { from: "parallel-analysis", to: "account", kind: "normal" },
    { from: "parallel-analysis", to: "market", kind: "normal" },
    { from: "account", to: "risk", kind: "normal" },
    { from: "market", to: "risk", kind: "normal" },
    { from: "risk", to: "risk-gate", kind: "normal" },
    { from: "risk-gate", to: "copy", kind: "normal" },
    { from: "risk-gate", to: "adjust-loop", kind: "condition-false" },
    { from: "adjust-loop", to: "market", kind: "loop" },
    { from: "copy", to: "approval", kind: "normal" },
    { from: "approval", to: "report", kind: "normal" },
    { from: "report", to: "final-check", kind: "normal" },
    { from: "final-check", to: "seal", kind: "normal" },
  ],
};

export function selectWorkflowLayout(
  workflowId?: string | null,
  workflowDoc?: WorkflowDocument | null,
): DagLayoutSpec {
  const id = workflowDoc?.id ?? workflowId;
  if (id === DEFAULT_WORKFLOW_ID) {
    return DEFAULT_LAYOUT;
  }
  return COLLAB_LAYOUT;
}

const DONE_EVENT_TYPES = new Set<RunEvent["type"]>([
  "node.output",
  "verify.checked",
  "review.completed",
  "gate.decided",
  "gate.autoApproved",
  "loop.adjusted",
]);

const ACTIVE_EVENT_TYPES = new Set<RunEvent["type"]>([
  "dispatch.decided",
  "node.started",
  "tool.called",
  "review.started",
  "review.retrying",
  "llm.retrying",
  "llm.completed",
  "llm.fallback",
  "loop.iteration",
]);

/**
 * Derive real-time per-node status and event history for the workflow DAG
 * from the ordered SSE / persisted RunEvent stream.
 */
export function deriveDagExecutionSummary(input: {
  readonly events: readonly RunEvent[];
  readonly workflowId?: string | null;
  readonly runStatus?: RunStatus | null;
}): DagExecutionSummary {
  const layout = selectWorkflowLayout(input.workflowId);
  const mutable: Record<
    string,
    {
      id: string;
      status: DagNodeStatus;
      eventCount: number;
      retryCount: number;
      lastAgentId: string | null;
      lastTitle: string | null;
      lastDetail: string | null;
      events: RunEvent[];
    }
  > = {};

  for (const node of layout.nodes) {
    mutable[node.id] = {
      id: node.id,
      status: "pending",
      eventCount: 0,
      retryCount: 0,
      lastAgentId: null,
      lastTitle: null,
      lastDetail: null,
      events: [],
    };
  }

  let loopIterations = 0;
  let activeNodeId: string | null = null;
  let runCompletedInEvents = false;

  for (const ev of input.events) {
    if (ev.type === "run.completed") {
      runCompletedInEvents = true;
    }
    if (ev.type === "loop.iteration") {
      loopIterations += 1;
    }
    const nodeId = ev.nodeId;
    if (!nodeId || !(nodeId in mutable)) {
      continue;
    }
    const entry = mutable[nodeId]!;
    entry.eventCount += 1;
    entry.events.push(ev);
    if (ev.agentId) {
      entry.lastAgentId = ev.agentId;
    }
    entry.lastTitle = ev.title;
    entry.lastDetail = ev.detail;

    if (ev.type === "review.retrying" || ev.type === "llm.retrying") {
      entry.retryCount += 1;
    }

    if (ev.type === "node.skipped") {
      entry.status = "skipped";
    } else if (ev.type === "gate.awaiting") {
      entry.status = "awaiting";
      activeNodeId = nodeId;
    } else if (ev.type === "review.failed" || ev.type === "budget.exceeded") {
      entry.status = "failed";
      activeNodeId = nodeId;
    } else if (DONE_EVENT_TYPES.has(ev.type)) {
      entry.status = "done";
      if (activeNodeId === nodeId) {
        activeNodeId = null;
      }
    } else if (ACTIVE_EVENT_TYPES.has(ev.type)) {
      if (entry.status !== "done" && entry.status !== "skipped") {
        entry.status = "running";
      }
      activeNodeId = nodeId;
    }
  }

  // Reconcile terminal states so completed runs do not leave pulsing nodes.
  const isTerminalComplete = input.runStatus === "completed" || runCompletedInEvents;
  const isTerminalStopped = input.runStatus === "stopped";
  for (const node of layout.nodes) {
    const entry = mutable[node.id]!;
    if (isTerminalComplete && entry.status === "running") {
      entry.status = "done";
    } else if (isTerminalStopped && entry.status === "running") {
      entry.status = "failed";
    }
  }
  if (isTerminalComplete) {
    activeNodeId = null;
  }

  // Reconcile condition gate & adjust-loop when downstream copy or loop already ran.
  const riskGateState = mutable["risk-gate"];
  const copyState = mutable["copy"];
  const loopState = mutable["adjust-loop"];
  if (
    riskGateState &&
    riskGateState.status === "pending" &&
    ((copyState && copyState.status !== "pending") ||
      (loopState && (loopState.status === "done" || loopState.status === "running")))
  ) {
    riskGateState.status = "done";
    if (riskGateState.lastTitle === null) {
      riskGateState.lastTitle =
        copyState && copyState.status !== "pending"
          ? "风控条件门已放行，进入下游合规文案"
          : "风控条件门分流至经济修正环";
    }
  }
  if (loopState && copyState && copyState.status !== "pending" && loopState.status === "pending") {
    loopState.status = "skipped";
  }

  let doneCount = 0;
  let runningCount = 0;
  let awaitingCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const node of layout.nodes) {
    const s = mutable[node.id]!.status;
    if (s === "done") doneCount += 1;
    else if (s === "running") runningCount += 1;
    else if (s === "awaiting") awaitingCount += 1;
    else if (s === "failed") failedCount += 1;
    else if (s === "skipped") skippedCount += 1;
  }

  return {
    layout,
    nodeStates: mutable,
    totalNodes: layout.nodes.length,
    doneCount,
    runningCount,
    awaitingCount,
    failedCount,
    skippedCount,
    loopIterations,
    activeNodeId,
  };
}
