import { describe, expect, test } from "vitest";

import type { RunEvent } from "../src/templates/agentops/types.js";
import { deriveDagExecutionSummary, selectWorkflowLayout } from "../web/src/lib/workflow-dag.js";

function ev(partial: Partial<RunEvent> & Pick<RunEvent, "seq" | "type">): RunEvent {
  return {
    nodeId: null,
    agentId: null,
    title: partial.type,
    detail: "",
    hash: `h-${String(partial.seq)}`,
    prevHash: `h-${String(partial.seq - 1)}`,
    ...partial,
  };
}

describe("workflow-dag state derivation", () => {
  test("selects 17-node collab layout by default and 13-node standard layout when specified", () => {
    const collab = selectWorkflowLayout("product-launch-review.v2");
    expect(collab.nodes).toHaveLength(17);
    expect(collab.edges.some((e) => e.kind === "loop" && e.from === "adjust-loop" && e.to === "market")).toBe(true);

    const standard = selectWorkflowLayout("product-launch-review");
    expect(standard.nodes).toHaveLength(13);
    expect(standard.nodes.some((n) => n.id === "parallel-analysis")).toBe(true);
  });

  test("tracks parallel challenge fan-out, retries, awaiting gate, and skipped adjust-loop", () => {
    const events: RunEvent[] = [
      ev({ seq: 1, type: "run.started", title: "启动会签" }),
      ev({ seq: 2, type: "node.started", nodeId: "plan", agentId: "planner" }),
      ev({ seq: 3, type: "node.output", nodeId: "plan", agentId: "planner" }),
      ev({ seq: 4, type: "node.started", nodeId: "challenge-procurement-lead", agentId: "procurement-lead" }),
      ev({ seq: 5, type: "review.retrying", nodeId: "challenge-pricing-lead", agentId: "pricing-lead" }),
      ev({ seq: 6, type: "node.output", nodeId: "challenge-procurement-lead", agentId: "procurement-lead" }),
      ev({ seq: 7, type: "node.started", nodeId: "copy", agentId: "copywriter" }),
      ev({ seq: 8, type: "node.output", nodeId: "copy", agentId: "copywriter" }),
      ev({ seq: 9, type: "gate.awaiting", nodeId: "approval", title: "等待掌柜拍板" }),
    ];

    const summary = deriveDagExecutionSummary({
      events,
      workflowId: "product-launch-review.v2",
      runStatus: "awaiting-approval",
    });

    expect(summary.nodeStates["plan"]?.status).toBe("done");
    expect(summary.nodeStates["challenge-procurement-lead"]?.status).toBe("done");
    expect(summary.nodeStates["challenge-pricing-lead"]?.status).toBe("running");
    expect(summary.nodeStates["challenge-pricing-lead"]?.retryCount).toBe(1);
    expect(summary.nodeStates["approval"]?.status).toBe("awaiting");
    expect(summary.nodeStates["adjust-loop"]?.status).toBe("skipped");
    expect(summary.awaitingCount).toBe(1);
    expect(summary.activeNodeId).toBe("approval");
  });

  test("reconciles running nodes to done on run.completed and failed on budget.exceeded/stopped", () => {
    const completedSummary = deriveDagExecutionSummary({
      events: [
        ev({ seq: 1, type: "node.started", nodeId: "seal" }),
        ev({ seq: 2, type: "run.completed" }),
      ],
      runStatus: "completed",
    });
    expect(completedSummary.nodeStates["seal"]?.status).toBe("done");
    expect(completedSummary.runningCount).toBe(0);

    const stoppedSummary = deriveDagExecutionSummary({
      events: [
        ev({ seq: 1, type: "node.started", nodeId: "risk" }),
        ev({ seq: 2, type: "budget.exceeded", nodeId: "risk", detail: "maxToolCalls" }),
      ],
      runStatus: "stopped",
    });
    expect(stoppedSummary.nodeStates["risk"]?.status).toBe("failed");
    expect(stoppedSummary.failedCount).toBe(1);
  });
});
