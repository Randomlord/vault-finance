import {
  centsToAmountInput,
  formatCents,
  parseAmountToCents,
  type BudgetPeriod,
  type BudgetWithSpend,
  type Category,
} from "@vault/shared";
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  Panel,
  Segmented,
  Select,
  SkeletonList,
  Spinner,
  Tabs,
  Tag,
} from "@vault/ui";
import { useRef, useState } from "react";
import { groupBudgets } from "../../lib/budgetGroups.js";
import { periodFigures } from "../../lib/budgetPeriod.js";
import { readSpreadsheet, SPREADSHEET_ACCEPT, SpreadsheetError } from "../../lib/spreadsheet.js";
import { useChat } from "../../state/chat.js";
import { useData } from "../../lib/useData.js";
import { useApp } from "../../state/store.js";
import type { Navigate } from "./AppShell.js";
import { BudgetPlannerPage } from "./BudgetPlannerPage.js";
import { BudgetVsActualPage } from "./BudgetVsActualPage.js";

const TABS = [
  { value: "budgets" as const, label: "This month" },
  { value: "compare" as const, label: "Budget vs actual" },
  { value: "planner" as const, label: "Planner" },
];
type BudgetTab = (typeof TABS)[number]["value"];

/**
 * Budgets and the budget planner were two sidebar entries that nobody could
 * tell apart. They're the same subject at two time horizons — what you've spent
 * this month, and how you intend to divide a month's income — so they're one
 * destination with tabs, plus the two laid over each other on one Sankey.
 */
export function BudgetsPage({
  onNavigate,
  initialTab,
}: {
  onNavigate: Navigate;
  initialTab?: string;
}) {
  const [tab, setTab] = useState<BudgetTab>(
    initialTab === "planner" ? "planner" : initialTab === "compare" ? "compare" : "budgets",
  );
  return (
    <div className="page">
      <Tabs items={TABS} value={tab} onChange={setTab} aria-label="Budget views" />
      {tab === "budgets" ? (
        <BudgetsTab onNavigate={onNavigate} />
      ) : tab === "compare" ? (
        <BudgetVsActualPage onNavigate={onNavigate} />
      ) : (
        <BudgetPlannerPage onNavigate={onNavigate} />
      )}
    </div>
  );
}

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const date = new Date(Date.UTC(y, m - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function BudgetsTab({ onNavigate }: { onNavigate: Navigate }) {
  const client = useApp((s) => s.client);
  const [month, setMonth] = useState(currentMonth());

  const weekStart = useApp((s) => s.reviewPrefs.weekStartsOn);
  const { data, loading, reload } = useData(
    () => client.budgets(month, weekStart),
    [client, month, weekStart],
  );
  const { data: categoryData } = useData(() => client.categories(), [client]);
  const categories = categoryData?.categories ?? [];
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  const [editing, setEditing] = useState<BudgetWithSpend | "new" | null>(null);

  // Bring an existing budget over from a spreadsheet: the assistant reads it
  // and proposes the categories and budgets, which you approve.
  const aiVisible = useApp((s) => s.aiVisible);
  const fileRef = useRef<HTMLInputElement>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importSheet = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    try {
      const sheet = await readSpreadsheet(file);
      const chat = useChat.getState();
      chat.newChat();
      chat.attach(sheet);
      onNavigate("assistant");
      void chat.send(`Import the budget in this spreadsheet (${sheet.name}).`);
    } catch (err) {
      setImportError(err instanceof SpreadsheetError ? err.message : "Couldn't read that file. Save it as CSV and try again.");
    }
  };

  const budgets = data?.budgets ?? [];
  const totalBudgeted = data?.totalBudgetedCents ?? 0;
  const totalSpent = data?.totalSpentCents ?? 0;
  const leftCents = totalBudgeted - totalSpent;
  const pctUsed = totalBudgeted > 0 ? Math.round((totalSpent / totalBudgeted) * 100) : 0;

  return (
    <div className="page" style={{ maxWidth: 920 }}>
      {/* Month switcher and actions; on a phone the buttons drop to their own line. */}
      <div className="row wrap" style={{ gap: "var(--space-2)" }}>
        <div className="row" style={{ gap: "var(--space-1)", flex: "1 0 auto" }}>
          <Button
            variant="ghost"
            icon="chevronLeft"
            onClick={() => setMonth(shiftMonth(month, -1))}
            aria-label="Previous month"
          />
          <span
            className="t-md t-semibold"
            style={{ minWidth: 140, textAlign: "center", fontFamily: "var(--font-heading)" }}
          >
            {monthLabel(month)}
          </span>
          <Button
            variant="ghost"
            icon="chevronRight"
            onClick={() => setMonth(shiftMonth(month, 1))}
            aria-label="Next month"
          />
        </div>
        <div className="row" style={{ gap: "var(--space-2)", marginLeft: "auto" }}>
          {aiVisible && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept={SPREADSHEET_ACCEPT}
                style={{ display: "none" }}
                onChange={(e) => {
                  void importSheet(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Button variant="secondary" icon="upload" title="Import an existing budget from a CSV or Excel file — the assistant sets it up" onClick={() => fileRef.current?.click()}>
                Import
              </Button>
            </>
          )}
          <Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
            Add budget
          </Button>
        </div>
      </div>
      {importError && (
        <div role="alert" className="t-sm" style={{ color: "var(--color-negative)" }}>
          {importError}
        </div>
      )}

      <div className="panel row wrap" style={{ gap: "var(--space-6)", alignItems: "baseline" }}>
        <div className="stat">
          <div className="stat-label">{monthLabel(month)} total</div>
          <div className="stat-value">
            {formatCents(totalSpent)}{" "}
            <span className="t-base t-tertiary" style={{ fontWeight: 500 }}>
              of {formatCents(totalBudgeted)}
            </span>
          </div>
        </div>
        {totalBudgeted > 0 && (
          <Tag variant={leftCents < 0 ? "negative" : "accent"}>
            {pctUsed}% used ·{" "}
            {leftCents < 0
              ? `${formatCents(-leftCents)} over`
              : `${formatCents(leftCents)} left`}
          </Tag>
        )}
      </div>

      <Panel title="Category budgets">
        <div className="stack-lg">
          {loading && !data ? (
            <SkeletonList rows={4} height={52} />
          ) : budgets.length === 0 ? (
            <EmptyState
              compact
              icon="target"
              title={`No budgets for ${monthLabel(month)}`}
              body="Add one to track spending against a weekly or monthly limit."
              action={
                <Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
                  Add budget
                </Button>
              }
            />
          ) : (
            groupBudgets(budgets, categories).map((g) => {
              const bars = g.budgets.map((b) => (
                <BudgetBar
                  key={b.id}
                  budget={b}
                  category={categoryById.get(b.categoryId)}
                  onClick={() => setEditing(b)}
                  onViewTransactions={() =>
                    onNavigate("transactions", { categoryId: b.categoryId })
                  }
                />
              ));
              // A budget on a top-level category with nothing under it needs no heading.
              if (!g.group || (g.budgets.length === 1 && g.budgets[0]!.categoryId === g.group.id)) return bars;
              const over = g.spentCents > g.limitCents;
              return (
                <section key={g.group.id} className="stack" aria-label={g.group.name}>
                  <div
                    className="row t-sm"
                    style={{
                      justifyContent: "space-between",
                      alignItems: "baseline",
                      paddingBottom: 6,
                      borderBottom: "1px solid var(--color-divider)",
                    }}
                  >
                    <span className="t-semibold" style={{ fontFamily: "var(--font-heading)" }}>
                      {g.group.name}
                    </span>
                    <span style={{ color: over ? "var(--color-negative)" : "var(--content-tertiary)" }}>
                      {formatCents(g.spentCents)} of {formatCents(g.limitCents)} this month
                    </span>
                  </div>
                  {bars}
                </section>
              );
            })
          )}
        </div>
      </Panel>

      {editing && (
        <BudgetDialog
          budget={editing === "new" ? null : editing}
          month={month}
          categories={categories}
          existingCategoryIds={new Set(budgets.map((b) => b.categoryId))}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function BudgetBar({
  budget,
  category,
  onClick,
  onViewTransactions,
}: {
  budget: BudgetWithSpend;
  category: Category | undefined;
  onClick: () => void;
  onViewTransactions: () => void;
}) {
  // Weekly budgets show this week (they reset every week); monthly ones the month.
  const { limit, spent, weekly } = periodFigures(budget);
  const pct = limit > 0 ? spent / limit : 0;
  const over = pct > 1;
  const color = category?.color ?? "var(--color-accent)";

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onClick()}
      style={{
        display: "block",
        width: "100%",
        background: "none",
        border: "none",
        padding: 0,
        cursor: "pointer",
        font: "inherit",
        color: "inherit",
        textAlign: "left",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "baseline",
          columnGap: 12,
          rowGap: 2,
          fontSize: "var(--text-sm)",
          marginBottom: 5,
        }}
      >
        <span style={{ fontWeight: 500, display: "flex", alignItems: "center", gap: 7, minWidth: 0, overflowWrap: "anywhere" }}>
          <span
            aria-hidden="true"
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: color,
              flex: "none",
            }}
          />
          {category?.name ?? "Unknown category"}
          {weekly && (
            <span style={{ fontWeight: 400, fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
              This week
            </span>
          )}
        </span>
        <span style={{ display: "flex", alignItems: "baseline", gap: 10, marginLeft: "auto" }}>
          <span
            style={{
              color: over ? "var(--color-negative)" : "var(--content-tertiary)",
            }}
          >
            {formatCents(spent)} of {formatCents(limit)}
            {over && " — over"}
          </span>
          <button className="tap-target"
            title="View this category's transactions"
            onClick={(e) => {
              e.stopPropagation();
              onViewTransactions();
            }}
            style={{
              border: 0,
              background: "none",
              cursor: "pointer",
              font: "inherit",
              fontSize: "var(--text-xs)",
              fontWeight: 600,
              color: "var(--content-tertiary)",
              padding: 0,
            }}
          >
            Transactions →
          </button>
        </span>
      </div>
      <div
        style={{
          height: 7,
          borderRadius: 99,
          background: "var(--color-neutral-900)",
          overflow: "hidden",
        }}
      >
        <div
          className="grow-x"
          style={{
            height: "100%",
            borderRadius: 99,
            width: `${Math.min(pct, 1) * 100}%`,
            background: over ? "var(--color-negative)" : color,
            transition: "width var(--dur-slow) var(--ease-out)",
          }}
        />
      </div>
    </div>
  );
}

function BudgetDialog({
  budget,
  month,
  categories,
  existingCategoryIds,
  onClose,
  onSaved,
}: {
  budget: BudgetWithSpend | null;
  month: string;
  categories: Category[];
  existingCategoryIds: Set<string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const client = useApp((s) => s.client);
  const weekStartLabel = useApp((s) => (s.reviewPrefs.weekStartsOn === "sunday" ? "Sunday" : "Monday"));
  const available = categories.filter(
    (c) => !existingCategoryIds.has(c.id) || c.id === budget?.categoryId,
  );
  const [categoryId, setCategoryId] = useState(budget?.categoryId ?? available[0]?.id ?? "");
  const [period, setPeriod] = useState<BudgetPeriod>(budget?.period ?? "monthly");
  const [amount, setAmount] = useState(
    budget ? centsToAmountInput(budget.periodAmountCents ?? budget.amountCents) : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountCents = parseAmountToCents(amount);
  const valid = categoryId && amountCents !== null && amountCents > 0;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (budget) {
        await client.updateBudget(budget.id, { amountCents: amountCents!, period });
      } else {
        await client.createBudget({
          categoryId,
          amountCents: amountCents!,
          rollover: false,
          period,
          month,
        });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!budget || busy) return;
    setBusy(true);
    try {
      await client.deleteBudget(budget.id);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={budget ? "Edit budget" : "Add budget"}
      onClose={onClose}
      actions={
        <>
          {budget && (
            <Button variant="ghost" onClick={() => void remove()} disabled={busy}>
              Delete
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={!valid || busy}>
            {busy ? <Spinner label="Saving" /> : "Save"}
          </Button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {!budget && (
          <Select
            label="Category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            {available.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        <Segmented
          aria-label="Resets"
          options={[
            { value: "monthly", label: "Monthly" },
            { value: "weekly", label: "Weekly" },
          ]}
          value={period}
          onChange={(v) => setPeriod(v as BudgetPeriod)}
        />
        <Field
          label={period === "weekly" ? "Weekly amount" : "Monthly amount"}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          inputMode="decimal"
          autoFocus
          placeholder={period === "weekly" ? "150.00" : "600.00"}
          error={
            amount && (amountCents === null || amountCents <= 0)
              ? "Enter a positive amount like 600.00"
              : undefined
          }
          hint={
            (period === "weekly"
              ? `Starts fresh every ${weekStartLabel} — about ${formatCents(Math.round(((amountCents ?? 0) * 30.44) / 7))} a month. `
              : "Starts fresh on the 1st of each month. ") +
            (budget
              ? "Changes apply from this budget's start month onward."
              : `Applies from ${monthLabel(month)} onward, until you change it.`)
          }
        />
        {error && (
          <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--color-negative)" }}>
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
}

