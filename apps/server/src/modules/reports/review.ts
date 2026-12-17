import type {
  CategorySpend,
  MonthSummary,
  PeriodReview,
  ReviewGroup,
  ReviewInsights,
  ReviewOverBudget,
  ReviewPace,
  ReviewPeriod,
  ReviewTotals,
  ReviewUnusual,
} from "@vault/shared";
import { and, asc, desc, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { accounts, budgets, categories, givingFunds, transactions, users } from "../../db/schema.js";
import { notTransfer } from "../../lib/transfers.js";
import { daysInMonth, monthlyAmountCents } from "../budgets/period.js";
import { readConfig as readGuiltFreeConfig } from "../guiltFree/routes.js";
import { detectSubscriptions } from "../subscriptions/routes.js";

/**
 * Everything the finance-review presenter shows for a week, month or year.
 * The pure helpers below hold the reasoning (and are unit-tested); the
 * loader at the bottom only gathers rows for them.
 */

type Category = typeof categories.$inferSelect;
type BudgetRow = Pick<typeof budgets.$inferSelect, "categoryId" | "amountCents" | "period" | "startsOn">;

const GREY = "#9aa0ab";

// ── dates ──

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDay(d);
}

function addMonths(day: string, n: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return isoDay(new Date(Date.UTC(y, m - 1 + n, 1)));
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Step a period start by whole periods. */
export function shiftStart(period: ReviewPeriod, start: string, by: number): string {
  if (period === "week") return addDays(start, 7 * by);
  return addMonths(start, period === "year" ? 12 * by : by);
}

/**
 * [start, end) for a review period plus the same-length period before it.
 * Months snap to the 1st and years to Jan 1; weeks are 7 days from `start`
 * (the client picks Sunday or Monday), defaulting to this week's Monday.
 */
export function reviewBounds(
  period: ReviewPeriod,
  start: string | undefined,
  today: Date = new Date(),
): { start: string; end: string; prevStart: string } {
  let first: string;
  if (period === "year") first = `${(start ?? isoDay(today)).slice(0, 4)}-01-01`;
  else if (period === "month") first = `${(start ?? isoDay(today)).slice(0, 7)}-01`;
  else if (start) first = start;
  else first = addDays(isoDay(today), -((today.getUTCDay() + 6) % 7));
  return { start: first, end: shiftStart(period, first, 1), prevStart: shiftStart(period, first, -1) };
}

// ── categories and budgets ──

/** Each category's top-level ancestor (itself when it has no parent). Cycles stop at the first repeat. */
export function rootsOf(cats: Pick<Category, "id" | "parentCategoryId">[]): Map<string, string> {
  const parent = new Map(cats.map((c) => [c.id, c.parentCategoryId]));
  const roots = new Map<string, string>();
  for (const c of cats) {
    let id = c.id;
    const seen = new Set<string>([id]);
    for (let p = parent.get(id); p && parent.has(p) && !seen.has(p); p = parent.get(id)) {
      seen.add(p);
      id = p;
    }
    roots.set(c.id, id);
  }
  return roots;
}

/** The category and everything under it. */
export function subtree(cats: Pick<Category, "id" | "parentCategoryId">[], rootId: string): Set<string> {
  const out = new Set([rootId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cats) {
      if (c.parentCategoryId && out.has(c.parentCategoryId) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Each category's budget over [start, end). Budgets are month-versioned (the
 * latest row started by a month applies to it) and stored per week or per
 * month; every month the range touches contributes its share by days. A
 * month before a category's first budget uses that first one: budgets are
 * often set up after the fact, and a review of last year against "no budget"
 * says nothing.
 */
export function budgetForRange(rows: BudgetRow[], start: string, end: string): Map<string, number> {
  const sorted = [...rows].sort((a, b) => b.startsOn.localeCompare(a.startsOn));
  const out = new Map<string, number>();
  for (let month = `${start.slice(0, 7)}-01`; month < end; month = addMonths(month, 1)) {
    const next = addMonths(month, 1);
    const days = daysBetween(start > month ? start : month, end < next ? end : next);
    if (days <= 0) continue;
    const ym = month.slice(0, 7);
    // Newest first: the first started row wins; until one is found, keep the earliest seen.
    const applies = new Map<string, BudgetRow>();
    const started = new Set<string>();
    for (const row of sorted) {
      if (started.has(row.categoryId)) continue;
      applies.set(row.categoryId, row);
      if (row.startsOn <= month) started.add(row.categoryId);
    }
    for (const row of applies.values()) {
      const share = (monthlyAmountCents(row, ym) * days) / daysInMonth(ym);
      out.set(row.categoryId, (out.get(row.categoryId) ?? 0) + share);
    }
  }
  for (const [k, v] of out) out.set(k, Math.round(v));
  return out;
}

/** Spending keyed by category id; uncategorized under null. */
type Spend = Map<string | null, number>;

const sumOver = (spend: { get(id: string): number | undefined }, ids: Iterable<string>) => {
  let s = 0;
  for (const id of ids) s += spend.get(id) ?? 0;
  return s;
};

/** Spending rolled up to top-level categories, each with its direct children, vs budgets. */
export function buildGroups(
  cats: Category[],
  spend: Spend,
  previous: Spend,
  average: Spend | null,
  budgetByCat: Map<string, number>,
): ReviewGroup[] {
  const expense = cats.filter((c) => c.kind !== "income");
  const groups: ReviewGroup[] = [];
  for (const root of expense.filter((c) => !c.parentCategoryId || !cats.some((p) => p.id === c.parentCategoryId))) {
    const all = subtree(expense, root.id);
    const children = expense
      .filter((c) => c.parentCategoryId === root.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => {
        const ids = subtree(expense, c.id);
        return {
          categoryId: c.id,
          name: c.name,
          color: c.color,
          spentCents: sumOver(spend, ids),
          budgetCents: sumOver(budgetByCat, ids),
        };
      })
      .filter((c) => c.spentCents > 0 || c.budgetCents > 0)
      .sort((a, b) => b.spentCents - a.spentCents);
    const g: ReviewGroup = {
      categoryId: root.id,
      name: root.name,
      color: root.color,
      spentCents: sumOver(spend, all),
      budgetCents: sumOver(budgetByCat, all),
      previousSpentCents: sumOver(previous, all),
      averageCents: average ? sumOver(average, all) : null,
      children,
    };
    if (g.spentCents > 0 || g.budgetCents > 0 || g.previousSpentCents > 0) groups.push(g);
  }
  const none = spend.get(null) ?? 0;
  const nonePrev = previous.get(null) ?? 0;
  if (none > 0 || nonePrev > 0) {
    groups.push({
      categoryId: null,
      name: "Uncategorized",
      color: GREY,
      spentCents: none,
      budgetCents: 0,
      previousSpentCents: nonePrev,
      averageCents: average ? (average.get(null) ?? 0) : null,
      children: [],
    });
  }
  return groups.sort((a, b) => b.spentCents - a.spentCents);
}

/**
 * Budgeted categories that went over, most over first. Budgets add up (as on
 * the Budgets page), so a budget covers its own category plus any categories
 * under it that have no budget of their own.
 */
export function overBudget(cats: Category[], spend: Spend, budgetByCat: Map<string, number>): ReviewOverBudget[] {
  const out: ReviewOverBudget[] = [];
  for (const [id, budget] of budgetByCat) {
    const cat = cats.find((c) => c.id === id);
    if (!cat || budget <= 0) continue;
    const covered = subtree(cats, id);
    for (const other of budgetByCat.keys()) {
      if (other !== id && covered.has(other)) for (const sub of subtree(cats, other)) covered.delete(sub);
    }
    const spent = sumOver(spend, covered);
    if (spent > budget) {
      out.push({ categoryId: id, name: cat.name, color: cat.color, spentCents: spent, budgetCents: budget, overCents: spent - budget });
    }
  }
  return out.sort((a, b) => b.overCents - a.overCents);
}

/** Straight-line projection of an open period's spending; null when it's over or hasn't begun. */
export function pace(start: string, end: string, today: string, spentCents: number, budgetCents: number): ReviewPace | null {
  if (today < start || today >= end) return null;
  const totalDays = daysBetween(start, end);
  const elapsedDays = daysBetween(start, today) + 1; // today counts
  return {
    elapsedDays,
    totalDays,
    projectedSpendingCents: Math.round((spentCents * totalDays) / elapsedDays),
    budgetCents,
  };
}

/**
 * One-time events a household budgets for separately: weddings, travel,
 * school, moving, a new baby. Matched on the category or any ancestor's name,
 * because there's no flag for it and these names are what people use.
 */
export const ONE_OFF_PATTERN =
  /\b(wedding|honeymoon|travel|vacation|trips?|holidays?|education|tuition|school|moving|relocation|baby|renovation|medical)\b/i;

export function oneOffCategoryIds(cats: Category[]): Set<string> {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const out = new Set<string>();
  for (const c of cats) {
    if (c.kind === "income") continue;
    const seen = new Set<string>();
    for (let cur: Category | undefined = c; cur && !seen.has(cur.id); cur = cur.parentCategoryId ? byId.get(cur.parentCategoryId) : undefined) {
      seen.add(cur.id);
      if (ONE_OFF_PATTERN.test(cur.name)) {
        out.add(c.id);
        break;
      }
    }
  }
  return out;
}

/**
 * Charges that stand out: several times the category's typical (median)
 * charge over the months before, or a big charge where there's no history
 * to compare with — unless it's from a merchant that charges regularly (rent,
 * a 401(k) deposit). Each merchant shows once, at its most unusual.
 */
export function findUnusual(
  txns: { id: string; postedAt: string; merchantName: string; amountCents: number; categoryId: string | null }[],
  typical: Map<string | null, { median: number; count: number }>,
  label: (categoryId: string | null) => { name: string; color: string },
  limit: number,
  regularMerchants: Set<string> = new Set(),
): ReviewUnusual[] {
  const out: (ReviewUnusual & { score: number })[] = [];
  for (const t of txns) {
    const spent = -t.amountCents;
    if (spent < 5_000) continue; // under $50 isn't worth a meeting
    const hist = typical.get(t.categoryId);
    const { name, color } = label(t.categoryId);
    let reason: string | null = null;
    let score = 0;
    if (hist && hist.count >= 3 && hist.median > 0) {
      const ratio = spent / hist.median;
      if (ratio >= 3) {
        reason = `${ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}× a typical ${name} charge`;
        score = ratio;
      }
    } else if (spent >= 50_000 && !regularMerchants.has(t.merchantName.toLowerCase())) {
      reason = `Large charge with little history in ${name}`;
      score = spent / 50_000;
    }
    if (reason) {
      out.push({ id: t.id, postedAt: t.postedAt, merchantName: t.merchantName, amountCents: t.amountCents, categoryName: name, color, reason, score });
    }
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((u) => !seen.has(u.merchantName.toLowerCase()) && !!seen.add(u.merchantName.toLowerCase()))
    .slice(0, limit)
    .map(({ score: _score, ...rest }) => rest);
}

// ── AI ──

/**
 * Parse the model's sectioned reply (SUMMARY / WINS / CONCERNS / SUGGESTIONS
 * headings with "- " bullets). Small local models drift on format, so
 * headings are matched loosely and stray markdown is stripped.
 */
export function parseInsights(text: string): ReviewInsights {
  const out: ReviewInsights = { summary: null, wins: [], concerns: [], suggestions: [] };
  let section: "summary" | "wins" | "concerns" | "suggestions" | null = null;
  const summary: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\*\*|__|^#+\s*/g, "").trim();
    if (!line) continue;
    const heading = /^(summary|wins?|concerns?|watch|suggestions?|goals?|ideas?|talk about|next steps?)\s*:?\s*(.*)$/i.exec(line);
    if (heading && !/^[-*•\d]/.test(line)) {
      const word = heading[1]!.toLowerCase();
      section = word.startsWith("summ")
        ? "summary"
        : word.startsWith("win")
          ? "wins"
          : word.startsWith("concern") || word === "watch"
            ? "concerns"
            : "suggestions";
      if (heading[2]) {
        if (section === "summary") summary.push(heading[2]);
        else out[section].push(heading[2]);
      }
      continue;
    }
    const item = line.replace(/^([-*•]|\d+[.)])\s*/, "");
    if (section === "summary" || section === null) summary.push(item);
    else out[section].push(item);
  }
  out.summary = summary.join(" ").trim() || null;
  for (const k of ["wins", "concerns", "suggestions"] as const) out[k] = out[k].slice(0, 6);
  return out;
}

const dollars = (c: number) => `$${Math.round(c / 100).toLocaleString("en-US")}`;

/** The prompt for a review's AI notes: the numbers, and what kind of notes to write. */
export function insightsPrompt(review: PeriodReview): string {
  const word = review.period;
  const lines = [
    review.period === "year"
      ? `Write a year-in-review for a household's ${review.start.slice(0, 4)} finances, for the couple to read together.`
      : `Write notes for a household's ${word}ly finance meeting covering ${review.start} to ${review.end} (end exclusive).`,
    "Use only the numbers below. Be specific and kind; plain text, no greetings.",
    "Reply in exactly this format:",
    "SUMMARY: one or two sentences with the bottom line",
    "WINS:",
    "- up to 4 things that went well",
    "CONCERNS:",
    "- up to 4 things to watch",
    review.period === "year"
      ? "SUGGESTIONS:\n- up to 5 concrete goals for next year, each with a number (a monthly amount, a target, a date)"
      : `SUGGESTIONS:\n- up to 4 things to talk about or decide before the next ${word}ly review`,
    "",
    `Income ${dollars(review.incomeCents)}, spending ${dollars(review.spendingCents)}, saved ${dollars(review.savedCents)}${review.savingsRate != null ? ` (${Math.round(review.savingsRate * 100)}%)` : ""}.`,
    `Previous ${word}: income ${dollars(review.previous.incomeCents)}, spending ${dollars(review.previous.spendingCents)}.`,
  ];
  if (review.average) lines.push(`3-${word} average spending: ${dollars(review.average.spendingCents)}.`);
  if (review.pace) lines.push(`Period still open: day ${review.pace.elapsedDays} of ${review.pace.totalDays}, on pace for ${dollars(review.pace.projectedSpendingCents)} spending.`);
  lines.push(
    "Groups (spent / budget / previous): " +
      review.groups.map((g) => `${g.name} ${dollars(g.spentCents)} / ${g.budgetCents ? dollars(g.budgetCents) : "no budget"} / ${dollars(g.previousSpentCents)}`).join("; "),
  );
  if (review.overBudget.length) lines.push("Over budget: " + review.overBudget.slice(0, 6).map((o) => `${o.name} by ${dollars(o.overCents)}`).join(", ") + ".");
  if (review.oneOffs.length) lines.push("One-time events: " + review.oneOffs.map((o) => `${o.name} ${dollars(o.spentCents)}`).join(", ") + ".");
  if (review.unusual.length) lines.push("Unusual charges: " + review.unusual.map((u) => `${u.merchantName} ${dollars(-u.amountCents)} (${u.reason})`).join(", ") + ".");
  if (review.guiltFree.length) lines.push("Guilt-free money: " + review.guiltFree.map((p) => `${p.displayName} ${dollars(p.spentCents)} of ${dollars(p.budgetCents)}`).join(", ") + ".");
  const cleanup = review.cleanup.reduce((s, c) => s + c.count, 0);
  if (cleanup) lines.push(`${cleanup} transactions still need a category.`);
  if (review.givingCents) lines.push(`Giving: ${dollars(review.givingCents)}.`);
  lines.push(`Net worth ${dollars(review.netWorth.startCents)} → ${dollars(review.netWorth.endCents)}.`);
  if (review.subscriptions) lines.push(`Subscriptions cost ${dollars(review.subscriptions.yearlyCents)} a year.`);
  if (review.topMerchants.length) lines.push("Top merchants: " + review.topMerchants.slice(0, 5).map((m) => `${m.name} ${dollars(m.spentCents)}`).join(", ") + ".");
  return lines.join("\n");
}

// ── loader ──

const spendSql = sql<string>`coalesce(sum(-${transactions.amountCents}) filter (where ${transactions.amountCents} < 0), 0)`;

export async function loadReview(
  app: FastifyInstance,
  period: ReviewPeriod,
  startParam: string | undefined,
  now: Date = new Date(),
): Promise<PeriodReview> {
  const db = app.db;
  const today = isoDay(now);
  const { start, end, prevStart } = reviewBounds(period, startParam, now);
  const year = period === "year";
  const inRange = (from: string, to: string) => and(gte(transactions.postedAt, from), lt(transactions.postedAt, to));
  const inPeriod = inRange(start, end);

  async function totals(from: string, to: string): Promise<ReviewTotals> {
    const [row] = await db
      .select({
        income: sql<string>`coalesce(sum(${transactions.amountCents}) filter (where ${transactions.amountCents} > 0), 0)`,
        spending: spendSql,
        count: sql<string>`count(*)`,
      })
      .from(transactions)
      .where(and(notTransfer, inRange(from, to)));
    const incomeCents = Number(row?.income ?? 0);
    const spendingCents = Number(row?.spending ?? 0);
    return { incomeCents, spendingCents, savedCents: incomeCents - spendingCents, transactionCount: Number(row?.count ?? 0) };
  }
  async function spendBy(from: string, to: string): Promise<Spend> {
    const rows = await db
      .select({ categoryId: transactions.categoryId, spent: spendSql })
      .from(transactions)
      .where(and(notTransfer, inRange(from, to)))
      .groupBy(transactions.categoryId);
    return new Map(rows.map((r) => [r.categoryId, Number(r.spent)]));
  }

  const cats = await db.select().from(categories);
  const byId = new Map(cats.map((c) => [c.id, c]));
  const label = (id: string | null) => {
    const c = id ? byId.get(id) : undefined;
    return { name: id ? (c?.name ?? "Unknown") : "Uncategorized", color: c?.color ?? GREY };
  };

  const current = await totals(start, end);
  const previous = await totals(prevStart, start);
  const spend = await spendBy(start, end);
  const prevSpend = await spendBy(prevStart, start);

  // The three periods before this one, for "vs your usual". Only periods with
  // any transactions count, so a household's first months don't drag it down.
  let average: ReviewTotals | null = null;
  let avgSpend: Spend | null = null;
  if (!year) {
    const sums: ReviewTotals = { incomeCents: 0, spendingCents: 0, savedCents: 0, transactionCount: 0 };
    const spendSum: Spend = new Map();
    let n = 0;
    for (let i = 1; i <= 3; i++) {
      const from = shiftStart(period, start, -i);
      const to = shiftStart(period, start, 1 - i);
      const t = await totals(from, to);
      if (t.transactionCount === 0) continue;
      n++;
      for (const k of ["incomeCents", "spendingCents", "savedCents", "transactionCount"] as const) sums[k] += t[k];
      for (const [k, v] of await spendBy(from, to)) spendSum.set(k, (spendSum.get(k) ?? 0) + v);
    }
    if (n > 0) {
      average = {
        incomeCents: Math.round(sums.incomeCents / n),
        spendingCents: Math.round(sums.spendingCents / n),
        savedCents: Math.round(sums.savedCents / n),
        transactionCount: Math.round(sums.transactionCount / n),
      };
      avgSpend = new Map([...spendSum].map(([k, v]) => [k, Math.round(v / n)]));
    }
  }

  const budgetRows = await db
    .select({ categoryId: budgets.categoryId, amountCents: budgets.amountCents, period: budgets.period, startsOn: budgets.startsOn })
    .from(budgets)
    .where(lt(budgets.startsOn, end));
  const budgetByCat = budgetForRange(budgetRows, start, end);
  const groups = buildGroups(cats, spend, prevSpend, avgSpend, budgetByCat);
  const totalBudget = groups.reduce((s, g) => s + g.budgetCents, 0);

  const categoryRows = [...spend]
    .filter(([, spent]) => spent > 0)
    .map(([categoryId, spentCents]) => ({ categoryId, ...label(categoryId), spentCents, previousSpentCents: prevSpend.get(categoryId) ?? 0 }))
    .sort((a, b) => b.spentCents - a.spentCents);

  const oneOffIds = oneOffCategoryIds(cats);
  const oneOffs: CategorySpend[] = categoryRows
    .filter((c) => c.categoryId && oneOffIds.has(c.categoryId))
    .map(({ previousSpentCents: _p, ...c }) => c);

  const limit = year ? 10 : 5;
  const merchants = await db
    .select({ name: transactions.merchantName, spent: sql<string>`sum(-${transactions.amountCents})`, count: sql<string>`count(*)` })
    .from(transactions)
    .where(and(notTransfer, inPeriod, lt(transactions.amountCents, 0)))
    .groupBy(transactions.merchantName)
    .orderBy(desc(sql`sum(-${transactions.amountCents})`))
    .limit(limit);

  const spendTxns = await db
    .select({
      id: transactions.id,
      postedAt: transactions.postedAt,
      merchantName: transactions.merchantName,
      amountCents: transactions.amountCents,
      categoryId: transactions.categoryId,
    })
    .from(transactions)
    .where(and(notTransfer, inPeriod, lt(transactions.amountCents, 0)))
    .orderBy(asc(transactions.amountCents));
  const toReviewTxn = (t: (typeof spendTxns)[number]) => ({
    id: t.id,
    postedAt: String(t.postedAt),
    merchantName: t.merchantName,
    amountCents: t.amountCents,
    categoryName: label(t.categoryId).name,
    color: label(t.categoryId).color,
  });

  // Typical charge per category over the half-year before the period.
  const history = await db
    .select({
      categoryId: transactions.categoryId,
      median: sql<string>`percentile_cont(0.5) within group (order by -${transactions.amountCents})`,
      count: sql<string>`count(*)`,
    })
    .from(transactions)
    .where(and(notTransfer, inRange(addDays(start, -180), start), lt(transactions.amountCents, 0)))
    .groupBy(transactions.categoryId);
  const typical = new Map(history.map((h) => [h.categoryId, { median: Number(h.median), count: Number(h.count) }]));
  // Merchants seen three or more times over the half-year before and the period: regular charges.
  const regular = await db
    .select({ name: sql<string>`lower(${transactions.merchantName})` })
    .from(transactions)
    .where(and(notTransfer, inRange(addDays(start, -180), end), lt(transactions.amountCents, 0)))
    .groupBy(sql`1`)
    .having(sql`count(*) >= 3`);
  const unusual = findUnusual(
    spendTxns.filter((t) => !(t.categoryId && oneOffIds.has(t.categoryId))).map((t) => ({ ...t, postedAt: String(t.postedAt) })),
    typical,
    label,
    limit,
    new Set(regular.map((r) => r.name)),
  );

  // Daily bars (weeks and months only).
  const dailySpending: PeriodReview["dailySpending"] = [];
  if (!year) {
    const byDate = new Map<string, number>();
    for (const t of spendTxns) byDate.set(String(t.postedAt), (byDate.get(String(t.postedAt)) ?? 0) - t.amountCents);
    for (let day = start; day < end; day = addDays(day, 1)) dailySpending.push({ date: day, spentCents: byDate.get(day) ?? 0 });
  }

  // Guilt-free money, per person.
  const gf = await readGuiltFreeConfig(app);
  const people = await db
    .select({ id: users.id, displayName: users.displayName, avatarColor: users.avatarColor })
    .from(users)
    .orderBy(asc(users.createdAt));
  const guiltFree = people
    .filter((p) => gf.people[p.id] && byId.has(gf.people[p.id]!))
    .map((p) => {
      const catId = gf.people[p.id]!;
      return {
        userId: p.id,
        displayName: p.displayName,
        avatarColor: p.avatarColor ?? null,
        spentCents: spend.get(catId) ?? 0,
        budgetCents: budgetByCat.get(catId) ?? 0,
        count: spendTxns.filter((t) => t.categoryId === catId).length,
      };
    });

  // Money waiting to be sorted.
  const everythingElse = cats.find((c) => c.isSystem && c.name.toLowerCase() === "everything else");
  const cleanup: PeriodReview["cleanup"] = [];
  for (const id of [null, ...(everythingElse ? [everythingElse.id] : [])]) {
    const rows = spendTxns.filter((t) => t.categoryId === id);
    if (rows.length) {
      cleanup.push({ categoryId: id, name: label(id).name, count: rows.length, spentCents: rows.reduce((s, t) => s - t.amountCents, 0) });
    }
  }

  // Giving: spending in the giving funds' categories (and theirs below).
  const funds = await db.select({ categoryId: givingFunds.categoryId }).from(givingFunds);
  const givingIds = new Set<string>();
  for (const f of funds) if (f.categoryId) for (const id of subtree(cats, f.categoryId)) givingIds.add(id);
  const givingCents = sumOver(spend, givingIds);

  // Balances then and now, rebuilt backward from today's balances.
  const accts = await db.select().from(accounts).where(isNull(accounts.archivedAt));
  const ids = accts.map((a) => a.id);
  const endAt = end < today ? end : addDays(today, 1);
  const flows = ids.length
    ? await db
        .select({
          accountId: transactions.accountId,
          fromStart: sql<string>`coalesce(sum(${transactions.amountCents}) filter (where ${transactions.postedAt} >= ${start}), 0)`,
          fromEnd: sql<string>`coalesce(sum(${transactions.amountCents}) filter (where ${transactions.postedAt} >= ${endAt}), 0)`,
        })
        .from(transactions)
        .where(and(inArray(transactions.accountId, ids), gte(transactions.postedAt, start)))
        .groupBy(transactions.accountId)
    : [];
  const flowOf = new Map(flows.map((f) => [f.accountId, f]));
  const accountRows = accts.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    startCents: a.balanceCents - Number(flowOf.get(a.id)?.fromStart ?? 0),
    endCents: a.balanceCents - Number(flowOf.get(a.id)?.fromEnd ?? 0),
  }));
  const netWorth = {
    startCents: accountRows.reduce((s, a) => s + a.startCents, 0),
    endCents: accountRows.reduce((s, a) => s + a.endCents, 0),
    byMonth: [] as number[],
  };

  // Year only: month by month, net worth by month end, subscriptions.
  const months: MonthSummary[] = [];
  let subscriptions: PeriodReview["subscriptions"] = null;
  if (year) {
    const monthly = await db
      .select({
        month: sql<string>`to_char(${transactions.postedAt}::date, 'YYYY-MM')`,
        income: sql<string>`coalesce(sum(${transactions.amountCents}) filter (where ${transactions.amountCents} > 0 and not ${transactions.isTransfer}), 0)`,
        spending: sql<string>`coalesce(sum(-${transactions.amountCents}) filter (where ${transactions.amountCents} < 0 and not ${transactions.isTransfer}), 0)`,
      })
      .from(transactions)
      .where(inPeriod)
      .groupBy(sql`1`);
    const byMonth = new Map(monthly.map((m) => [m.month, m]));
    const flowByMonth = ids.length
      ? await db
          .select({ month: sql<string>`to_char(${transactions.postedAt}::date, 'YYYY-MM')`, net: sql<string>`coalesce(sum(${transactions.amountCents}), 0)` })
          .from(transactions)
          .where(and(inArray(transactions.accountId, ids), gte(transactions.postedAt, start)))
          .groupBy(sql`1`)
      : [];
    const nowTotal = accts.reduce((s, a) => s + a.balanceCents, 0);
    for (let first = start; first < end && first <= today; first = addMonths(first, 1)) {
      const m = first.slice(0, 7);
      const row = byMonth.get(m);
      const incomeCents = Number(row?.income ?? 0);
      const spendingCents = Number(row?.spending ?? 0);
      months.push({
        month: m,
        incomeCents,
        spendingCents,
        netCents: incomeCents - spendingCents,
        savingsRate: incomeCents > 0 ? Math.round(((incomeCents - spendingCents) / incomeCents) * 1000) / 1000 : null,
      });
      const after = flowByMonth.filter((f) => f.month > m).reduce((s, f) => s + Number(f.net), 0);
      netWorth.byMonth.push(nowTotal - after);
    }
    const subs = await detectSubscriptions(app);
    subscriptions = {
      yearlyCents: subs.yearlyTotalCents,
      top: subs.subscriptions
        .filter((s) => !s.stale)
        .slice(0, 6)
        .map((s) => ({ name: s.merchantName, yearlyCents: s.monthlyCents * 12 })),
    };
  }

  return {
    period,
    start,
    end,
    ...current,
    savingsRate: current.incomeCents > 0 ? Math.round((current.savedCents / current.incomeCents) * 1000) / 1000 : null,
    previous,
    average,
    categories: categoryRows,
    groups,
    overBudget: overBudget(cats, spend, budgetByCat),
    pace: pace(start, end, today, current.spendingCents, totalBudget),
    topMerchants: merchants.map((m) => ({ name: m.name, spentCents: Number(m.spent), count: Number(m.count) })),
    largestPurchases: spendTxns.slice(0, limit).map(toReviewTxn),
    unusual,
    oneOffs,
    guiltFree,
    cleanup,
    givingCents,
    accounts: accountRows,
    netWorth,
    dailySpending,
    months,
    subscriptions,
  };
}
