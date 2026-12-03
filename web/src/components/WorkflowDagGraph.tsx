import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  GitBranch,
  Gavel,
  Lock,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  Wrench,
} from "lucide-react";
import { useId, useMemo, useState } from "react";

import type { RunEvent, RunStatus, WorkflowNode } from "../../../src/templates/agentops/types.js";
import { cn } from "../lib/cn.js";
import { shortHash } from "../lib/format.js";
import {
  deriveDagExecutionSummary,
  type DagEdge,
  type DagLayoutNode,
  type DagNodeStatus,
} from "../lib/workflow-dag.js";
import { Panel, PanelHead, Pill, type PillTone } from "./Primitives.js";

const NODE_W = 112;
const NODE_H = 58;
const COL_GAP = 30;
const ROW_GAP = 18;
const PAD_X = 16;
const PAD_Y = 24;
const LOOP_BOTTOM_MARGIN = 34;

function nodeBox(node: DagLayoutNode): { left: number; top: number } {
  return {
    left: PAD_X + node.col * (NODE_W + COL_GAP),
    top: PAD_Y + node.row * (NODE_H + ROW_GAP),
  };
}

function edgePath(from: DagLayoutNode, to: DagLayoutNode, edge: DagEdge): string {
  const f = nodeBox(from);
  const t = nodeBox(to);
  if (edge.kind === "loop") {
    const startX = f.left + NODE_W / 2;
    const startY = f.top + NODE_H;
    const endX = t.left + NODE_W / 2;
    const endY = t.top + NODE_H + 2;
    const arcY = Math.max(startY, endY) + 22;
    const dir = endX < startX ? -1 : 1;
    const r = Math.min(10, Math.abs(endX - startX) / 4);
    return [
      `M ${String(startX)} ${String(startY)}`,
      `L ${String(startX)} ${String(arcY - r)}`,
      `Q ${String(startX)} ${String(arcY)} ${String(startX + dir * r)} ${String(arcY)}`,
      `L ${String(endX - dir * r)} ${String(arcY)}`,
      `Q ${String(endX)} ${String(arcY)} ${String(endX)} ${String(arcY - r)}`,
      `L ${String(endX)} ${String(endY)}`,
    ].join(" ");
  }
  if (edge.kind === "condition-false") {
    const startX = f.left + NODE_W / 2;
    const startY = f.top + NODE_H;
    const endX = t.left + NODE_W / 2;
    const endY = t.top - 2;
    return `M ${String(startX)} ${String(startY)} L ${String(endX)} ${String(endY)}`;
  }
  const startX = f.left + NODE_W;
  const startY = f.top + NODE_H / 2;
  const endX = t.left - 2;
  const endY = t.top + NODE_H / 2;
  const midX = (startX + endX) / 2;
  return `M ${String(startX)} ${String(startY)} C ${String(midX)} ${String(startY)}, ${String(midX)} ${String(endY)}, ${String(endX)} ${String(endY)}`;
}

function kindIcon(kind: WorkflowNode["kind"]) {
  switch (kind) {
    case "tool":
      return Wrench;
    case "condition":
    case "parallel":
      return GitBranch;
    case "loop":
      return RotateCcw;
    case "humanGate":
      return Gavel;
    case "verify":
      return ShieldCheck;
    case "commit":
      return Lock;
    default:
      return Bot;
  }
}

function kindLabel(kind: WorkflowNode["kind"]): string {
  switch (kind) {
    case "tool":
      return "工具";
    case "condition":
      return "条件";
    case "parallel":
      return "并行";
    case "loop":
      return "回环";
    case "humanGate":
      return "拍板";
    case "verify":
      return "验签";
    case "commit":
      return "封存";
    default:
      return "角色";
  }
}

function statusPillTone(status: DagNodeStatus): PillTone {
  switch (status) {
    case "done":
      return "jade";
    case "running":
    case "failed":
      return "seal";
    case "awaiting":
      return "ochre";
    default:
      return "plain";
  }
}

const STATUS_STYLE: Record<
  DagNodeStatus,
  {
    readonly card: string;
    readonly badge: string;
    readonly label: string;
  }
> = {
  pending: {
    card: "border-paper-300 bg-paper-50/90 text-ink-500",
    badge: "bg-paper-200 text-ink-600",
    label: "待命",
  },
  running: {
    card: "border-seal-500 bg-seal-100/80 text-ink-900 shadow-[0_0_0_2px_rgba(196,68,43,0.18)]",
    badge: "bg-seal-500 text-paper-50",
    label: "执行中",
  },
  awaiting: {
    card: "border-ochre-500 bg-ochre-100/90 text-ink-900 shadow-[0_0_0_2px_rgba(176,122,46,0.20)]",
    badge: "bg-ochre-600 text-paper-50",
    label: "待拍板",
  },
  done: {
    card: "border-jade-500/70 bg-jade-100/65 text-ink-900",
    badge: "bg-jade-500 text-paper-50",
    label: "完成",
  },
  failed: {
    card: "border-seal-500 bg-seal-100 text-seal-700",
    badge: "bg-seal-600 text-paper-50",
    label: "拦截/异常",
  },
  skipped: {
    card: "border-paper-300/80 border-dashed bg-paper-100/50 text-ink-400 opacity-75",
    badge: "bg-paper-200/80 text-ink-400",
    label: "跳过",
  },
};

function StatusIcon({ status }: { readonly status: DagNodeStatus }): React.JSX.Element {
  switch (status) {
    case "done":
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-jade-600" />;
    case "running":
      return (
        <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
          <span className="absolute inline-flex h-full w-full rounded-full bg-seal-500/75 animate-ping" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-seal-500" />
        </span>
      );
    case "awaiting":
      return <Clock3 className="h-3.5 w-3.5 shrink-0 text-ochre-600" />;
    case "failed":
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-seal-600" />;
    case "skipped":
      return <SkipForward className="h-3 w-3 shrink-0 text-ink-400" />;
    default:
      return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-paper-300" />;
  }
}

export function WorkflowDagGraph({
  events,
  workflowId,
  runStatus,
  liveStreaming,
}: {
  readonly events: readonly RunEvent[];
  readonly workflowId?: string | null;
  readonly runStatus?: RunStatus | null;
  readonly liveStreaming?: boolean;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const markerPrefix = useId().replace(/:/g, "");

  const summary = useMemo(
    () =>
      deriveDagExecutionSummary({
        events,
        workflowId: workflowId ?? null,
        runStatus: runStatus ?? null,
      }),
    [events, workflowId, runStatus],
  );

  const { layout, nodeStates } = summary;
  const nodeMap = useMemo(() => {
    const m = new Map<string, DagLayoutNode>();
    for (const n of layout.nodes) m.set(n.id, n);
    return m;
  }, [layout.nodes]);

  const canvasW = PAD_X * 2 + layout.cols * NODE_W + (layout.cols - 1) * COL_GAP;
  const canvasH = PAD_Y * 2 + layout.rows * NODE_H + (layout.rows - 1) * ROW_GAP + LOOP_BOTTOM_MARGIN;

  const parallelNodes = useMemo(() => {
    const ids = ["challenge-procurement-lead", "challenge-pricing-lead", "challenge-growth-operator"];
    const found = ids.map((id) => nodeMap.get(id)).filter((n): n is DagLayoutNode => n !== undefined);
    if (found.length !== 3) return null;
    const first = nodeBox(found[0]!);
    const last = nodeBox(found[2]!);
    return {
      x: first.left - 8,
      y: first.top - 15,
      w: NODE_W + 16,
      h: last.top + NODE_H - first.top + 23,
      labelX: first.left + NODE_W / 2,
      labelY: first.top - 4,
    };
  }, [nodeMap]);

  const loopEdgeMeta = useMemo(() => {
    const loopEdge = layout.edges.find((e) => e.kind === "loop");
    if (!loopEdge) return null;
    const from = nodeMap.get(loopEdge.from);
    const to = nodeMap.get(loopEdge.to);
    if (!from || !to) return null;
    const f = nodeBox(from);
    const t = nodeBox(to);
    const arcY = Math.max(f.top + NODE_H, t.top + NODE_H + 2) + 22;
    const fromStatus = nodeStates[from.id]?.status;
    return {
      labelX: (f.left + t.left + NODE_W) / 2,
      labelY: arcY + 14,
      active: fromStatus === "done" || fromStatus === "running",
    };
  }, [layout.edges, nodeMap, nodeStates]);

  const activeOrSelectedId = selectedNodeId ?? summary.activeNodeId;
  const inspectedNode = activeOrSelectedId ? nodeMap.get(activeOrSelectedId) ?? null : null;
  const inspectedState = activeOrSelectedId ? nodeStates[activeOrSelectedId] ?? null : null;

  return (
    <Panel data-testid="workflow-dag-panel">
      <PanelHead
        title="DAG 工作流实时编排状态图"
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            {liveStreaming ? <Pill tone="jade">SSE 实时驱动</Pill> : <Pill tone="plain">事件溯源视图</Pill>}
            <Pill tone="plain" className="tabular">
              {summary.doneCount} / {summary.totalNodes} 节点完成
            </Pill>
            {summary.loopIterations > 0 ? (
              <Pill tone="ochre">修正环 ×{summary.loopIterations}</Pill>
            ) : null}
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded-md border border-paper-300 bg-paper-50 px-2 py-0.5 text-[11px] font-medium text-ink-600 transition-colors hover:bg-paper-100 hover:text-ink-900"
            >
              {expanded ? (
                <>
                  收起 <ChevronUp className="h-3 w-3" />
                </>
              ) : (
                <>
                  展开 <ChevronDown className="h-3 w-3" />
                </>
              )}
            </button>
          </div>
        }
      />

      {expanded ? (
        <div className="p-3 sm:p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-500">
            <span className="min-w-0">
              拓扑：<strong className="font-mono text-ink-700">{layout.workflowId}</strong> ·{" "}
              {layout.title}
              <span className="hidden sm:inline">（点击任意节点查看实时调度与事件明细）</span>
            </span>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-ink-600">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-jade-500" /> 已完成
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-seal-500" /> 执行中
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-ochre-500" /> 待拍板
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full border border-dashed border-ink-400 bg-paper-200" /> 待命/跳过
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3.5 border-t-[1.5px] border-dashed border-ochre-500" /> 修正环
              </span>
            </div>
          </div>

          <div
            data-testid="workflow-dag-scroll"
            tabIndex={0}
            aria-label="DAG 工作流编排画布，可横向滚动查看全部节点"
            className="w-full overflow-x-auto rounded-xl border border-paper-200 bg-paper-100/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-seal-500"
          >
            <div
              className="relative"
              style={{ width: `${String(canvasW)}px`, height: `${String(canvasH)}px` }}
            >
              <svg
                width={canvasW}
                height={canvasH}
                viewBox={`0 0 ${String(canvasW)} ${String(canvasH)}`}
                className="pointer-events-none absolute inset-0"
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id={`${markerPrefix}-muted`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M 0 0.5 L 5.5 3 L 0 5.5 z" fill="#b8ab96" />
                  </marker>
                  <marker
                    id={`${markerPrefix}-active`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M 0 0.5 L 5.5 3 L 0 5.5 z" fill="#2e6b52" />
                  </marker>
                  <marker
                    id={`${markerPrefix}-running`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M 0 0.5 L 5.5 3 L 0 5.5 z" fill="#c4442b" />
                  </marker>
                  <marker
                    id={`${markerPrefix}-loop`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M 0 0.5 L 5.5 3 L 0 5.5 z" fill="#b07a2e" />
                  </marker>
                </defs>

                {parallelNodes ? (
                  <g>
                    <rect
                      x={parallelNodes.x}
                      y={parallelNodes.y}
                      width={parallelNodes.w}
                      height={parallelNodes.h}
                      rx={12}
                      fill="rgba(253, 251, 245, 0.55)"
                      stroke="#d9cdb4"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <text
                      x={parallelNodes.labelX}
                      y={parallelNodes.labelY}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontWeight="600"
                      fill="#6f6557"
                    >
                      三方并行质询
                    </text>
                  </g>
                ) : null}

                {layout.edges.map((edge) => {
                  const from = nodeMap.get(edge.from);
                  const to = nodeMap.get(edge.to);
                  if (!from || !to) return null;
                  const fromState = nodeStates[from.id]?.status;
                  const toState = nodeStates[to.id]?.status;
                  const isRunningEdge = fromState === "done" && toState === "running";
                  const isActive =
                    fromState === "done" &&
                    (toState === "done" || toState === "running" || toState === "awaiting" || toState === "failed");
                  const isLoop = edge.kind === "loop" || edge.kind === "condition-false";
                  const isLoopActive = isLoop && (fromState === "done" || fromState === "running");
                  const stroke = isLoop
                    ? isLoopActive
                      ? "#b07a2e"
                      : "#c9beab"
                    : isRunningEdge
                      ? "#c4442b"
                      : isActive
                        ? "#2e6b52"
                        : "#c9beab";
                  const marker = isLoop
                    ? isLoopActive
                      ? `url(#${markerPrefix}-loop)`
                      : `url(#${markerPrefix}-muted)`
                    : isRunningEdge
                      ? `url(#${markerPrefix}-running)`
                      : isActive
                        ? `url(#${markerPrefix}-active)`
                        : `url(#${markerPrefix}-muted)`;
                  return (
                    <path
                      key={`${edge.from}->${edge.to}`}
                      d={edgePath(from, to, edge)}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={isActive || isLoopActive ? 1.8 : 1.3}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={isLoop ? "4 3" : isRunningEdge ? "4 3" : undefined}
                      className={isRunningEdge ? "dag-flow" : undefined}
                      markerEnd={marker}
                    />
                  );
                })}

                {loopEdgeMeta ? (
                  <text
                    x={loopEdgeMeta.labelX}
                    y={loopEdgeMeta.labelY}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="500"
                    fill={loopEdgeMeta.active ? "#8e5f1e" : "#8c8172"}
                  >
                    {loopEdgeMeta.active ? "Self-Loop 修正重签回环（已触发）" : "Self-Loop 修正重签回环"}
                  </text>
                ) : null}
              </svg>

              {layout.nodes.map((node) => {
                const state = nodeStates[node.id]!;
                const style = STATUS_STYLE[state.status];
                const { left, top } = nodeBox(node);
                const Icon = kindIcon(node.kind);
                const isSelected = activeOrSelectedId === node.id;
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`dag-node-${node.id}`}
                    data-status={state.status}
                    aria-pressed={isSelected}
                    aria-label={`${node.shortLabel}（${style.label}）`}
                    onClick={() => setSelectedNodeId((prev) => (prev === node.id ? null : node.id))}
                    style={{
                      left: `${String(left)}px`,
                      top: `${String(top)}px`,
                      width: `${String(NODE_W)}px`,
                      height: `${String(NODE_H)}px`,
                    }}
                    title={`${node.label}（${style.label}）· 点击查看调度与事件明细`}
                    className={cn(
                      "absolute flex flex-col justify-between rounded-lg border px-2 py-1.5 text-left transition-all duration-150",
                      style.card,
                      isSelected
                        ? "ring-2 ring-ink-900/65 ring-offset-1 ring-offset-paper-50 shadow-sm"
                        : "hover:-translate-y-px hover:border-ink-500 hover:shadow-sm",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5 rounded px-1.5 py-[1px] text-[9px] font-medium leading-tight",
                          style.badge,
                        )}
                      >
                        <Icon className="h-2.5 w-2.5 shrink-0" />
                        {kindLabel(node.kind)}
                      </span>
                      <StatusIcon status={state.status} />
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[11px] font-semibold leading-tight">
                        {node.shortLabel}
                      </span>
                      {state.retryCount > 0 ? (
                        <span className="shrink-0 rounded bg-ochre-100 px-1 text-[9px] font-bold text-ochre-700">
                          ↻{state.retryCount}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {inspectedNode && inspectedState ? (
            <div
              data-testid="dag-node-inspector"
              className="mt-2.5 rounded-xl border border-paper-200 bg-paper-50 px-3 py-2 text-[11.5px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-ink-900">{inspectedNode.label}</span>
                  <span className="font-mono text-[10.5px] text-ink-400">({inspectedNode.id})</span>
                  <Pill tone={statusPillTone(inspectedState.status)}>
                    {STATUS_STYLE[inspectedState.status].label}
                  </Pill>
                  {inspectedState.lastAgentId ? (
                    <Pill tone="plain">调度角色：{inspectedState.lastAgentId}</Pill>
                  ) : null}
                </div>
                <span className="tabular text-[10.5px] text-ink-400">
                  关联事件 {inspectedState.eventCount} 条
                  {inspectedState.retryCount > 0 ? ` · 自愈重试 ${String(inspectedState.retryCount)} 次` : ""}
                </span>
              </div>
              {inspectedState.lastTitle ? (
                <p className="mt-1 text-[11px] leading-relaxed text-ink-600">
                  <span className="font-medium text-ink-800">{inspectedState.lastTitle}</span>
                  {inspectedState.lastDetail ? ` — ${inspectedState.lastDetail}` : ""}
                  {inspectedState.events.at(-1)?.hash ? (
                    <span className="ml-1.5 font-mono text-[10px] text-ink-400">
                      #{shortHash(inspectedState.events.at(-1)!.hash)}
                    </span>
                  ) : null}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-ink-400">该节点尚未产生运行事件，等待上游依赖就绪。</p>
              )}
            </div>
          ) : (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-paper-300/90 bg-paper-50/70 px-3 py-2 text-[11px] text-ink-500">
              <span>
                {events.length === 0
                  ? "工作流待命：发起评审后将按 SSE 事件流实时点亮各节点与分支连线。"
                  : "点击上方任意 DAG 节点，查看对应智能体调度记录、自愈重试与 SHA-256 事件指纹。"}
              </span>
              <span className="font-mono text-[10px] text-ink-400 sm:hidden">← 左右滑动查看完整拓扑 →</span>
            </div>
          )}
        </div>
      ) : null}
    </Panel>
  );
}
