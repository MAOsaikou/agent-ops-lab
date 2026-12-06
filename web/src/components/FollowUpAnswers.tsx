import { useId, useRef } from "react";

import type { AnswerKind } from "../../../src/templates/agentops/compose.js";
import { cn } from "../lib/cn.js";
import { Pill } from "./Primitives.js";

export type FollowUpItem = {
  readonly id: string;
  readonly kind: AnswerKind;
  readonly ask: string;
  /** Present only when a labelled demo number was actually used in the shown totals. */
  readonly demo?: string;
};

/**
 * First-screen follow-up: the merchant still owes a required fact. When no demo value was used,
 * the prompt asks them to fill it in before any pricing advice is given.
 */
export function FollowUpAnswers({
  items,
  values,
  disabled,
  fieldErrors = {},
  formError = null,
  onChange,
  onSubmit,
  onSubmitAll,
}: {
  readonly items: readonly FollowUpItem[];
  readonly values: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly formError?: string | null;
  readonly onChange: (id: string, value: string) => void;
  readonly onSubmit: (item: FollowUpItem) => string | null;
  readonly onSubmitAll: () => string | null;
}): React.JSX.Element | null {
  const baseId = useId();
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  if (items.length === 0) return null;

  const headingId = `${baseId}-heading`;
  const honest = items.every((item) => item.demo === undefined);
  const filledCount = items.filter((item) => (values[item.id] ?? "").trim().length > 0).length;

  const focusField = (id: string | null): void => {
    if (id !== null) {
      inputRefs.current[id]?.focus();
    }
  };

  const handleBatchSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (disabled) return;
    const focusId = onSubmitAll();
    focusField(focusId);
  };

  return (
    <section
      data-testid="followup-questions"
      aria-labelledby={headingId}
      className="min-w-0 rounded-xl border border-ochre-500/30 bg-ochre-100/50 px-2.5 py-2"
    >
      <form aria-labelledby={headingId} onSubmit={handleBatchSubmit} noValidate className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div id={headingId} className="min-w-0 text-[11.5px] font-semibold text-ochre-500">
            {honest
              ? `还差 ${String(items.length)} 项资料，先补齐再核算，不用演示数字试算`
              : `还差 ${String(items.length)} 项资料，上面的数字暂按演示值试算`}
          </div>
          <button
            type="submit"
            data-testid="answer-submit-all"
            disabled={disabled}
            className="shrink-0 rounded bg-ink-900 px-2.5 py-1 text-[11px] font-medium text-paper-50 shadow-sm transition hover:bg-ink-800 active:scale-[0.98] disabled:opacity-50"
          >
            {disabled
              ? "正在补充重评…"
              : filledCount > 0
                ? `一键补全已填（${String(filledCount)} 项）并重评`
                : "一键补全已填项并重评"}
          </button>
        </div>

        {formError === null ? null : (
          <p
            role="alert"
            data-testid="followup-error"
            className="mt-1.5 rounded-lg bg-seal-100/70 px-2 py-1 text-[11px] text-seal-600"
          >
            {formError}
          </p>
        )}

        <ul className="mt-1.5 space-y-1.5">
          {items.map((item, index) => {
            const inputId = `${baseId}-${item.id}`;
            const errorId = `${baseId}-${item.id}-error`;
            const rowError = fieldErrors[item.id];
            return (
              <li key={item.id} className="min-w-0 flex flex-col gap-1">
                <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 text-[11.5px] leading-snug text-ink-800">
                    <label htmlFor={inputId} className="font-medium">
                      {item.ask}
                    </label>{" "}
                    {item.demo !== undefined ? (
                      <Pill tone="ochre">未提供，演示值 {item.demo}</Pill>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 shrink-0 items-center gap-1.5">
                    <input
                      ref={(el) => {
                        inputRefs.current[item.id] = el;
                      }}
                      id={inputId}
                      name={item.id}
                      type="text"
                      inputMode={item.kind === "orders" ? "numeric" : "decimal"}
                      enterKeyHint={index === items.length - 1 ? "done" : "next"}
                      data-testid={`answer-input-${item.id}`}
                      disabled={disabled}
                      value={values[item.id] ?? ""}
                      aria-invalid={rowError !== undefined}
                      aria-describedby={rowError !== undefined ? errorId : undefined}
                      onChange={(event) => {
                        onChange(item.id, event.target.value);
                      }}
                      placeholder={item.kind === "orders" ? "输入单量" : "输入金额"}
                      className={cn(
                        "w-24 min-w-0 flex-1 rounded border bg-paper-50 px-2 py-1 text-[12px] text-ink-900 focus:outline-none focus:ring-1 sm:flex-none",
                        rowError !== undefined
                          ? "border-seal-500 ring-1 ring-seal-500/40 focus:ring-seal-500"
                          : "border-paper-300 focus:ring-ochre-500",
                      )}
                    />
                    <button
                      type="button"
                      data-testid={`answer-submit-${item.id}`}
                      disabled={disabled}
                      onClick={() => {
                        const focusId = onSubmit(item);
                        focusField(focusId);
                      }}
                      className="shrink-0 rounded border border-paper-300 bg-paper-50 px-2.5 py-1 text-[11px] font-medium text-ink-700 transition hover:bg-paper-150 active:scale-[0.98] disabled:opacity-50"
                    >
                      补充并重评
                    </button>
                  </div>
                </div>
                {rowError === undefined ? null : (
                  <p id={errorId} className="text-[11px] text-seal-600">
                    {rowError}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </form>
    </section>
  );
}
