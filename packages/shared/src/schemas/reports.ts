import { z } from "zod";
import { MonthSummary } from "./cashflow.js";

export const CategorySpend = z.object({
  categoryId: z.string().uuid().nullable(),
  name: z.string(),
  color: z.string(),
  spentCents: z.number().int(),
});
export type CategorySpend = z.infer<typeof CategorySpend>;

export const MonthlyReport = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  incomeCents: z.number().int(),
  spendingCents: z.number().int(),
  savedCents: z.number().int(),
  savingsRate: z.number().nullable(),
  topCategories: z.array(CategorySpend),
  /**
   * AI commentary, generated once per closed month and cached server-side
   * (monthly_report_snapshots). Null when AI is disabled/unreachable and
   * nothing was cached — the report is fully useful without it.
   */
  aiSummary: z.string().nullable(),
});
export type MonthlyReport = z.infer<typeof MonthlyReport>;

export const YearlyReport = z.object({
  year: z.number().int(),
  months: z.array(MonthSummary),
  totalIncomeCents: z.number().int(),
  totalSpendingCents: z.number().int(),
  totalSavedCents: z.number().int(),
  savingsRate: z.number().nullable(),
});
export type YearlyReport = z.infer<typeof YearlyReport>;

export const ReviewPeriod = z.enum(["week", "month", "year"]);
export type ReviewPeriod = z.infer<typeof ReviewPeriod>;

export const ReviewQuery = z.object({
  period: ReviewPeriod.default("month"),
  /** First day of the period. Defaults to the current week (Monday) or month. */
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ReviewQuery = z.infer<typeof ReviewQuery>;

export const ReviewTotals = z.object({
  incomeCents: z.number().int(),
  spendingCents: z.number().int(),
  savedCents: z.number().int(),
  transactionCount: z.number().int(),
});
export type ReviewTotals = z.infer<typeof ReviewTotals>;

export const ReviewMerchant = z.object({
  name: z.string(),
  spentCents: z.number().int(),
  count: z.number().int(),
});
export type ReviewMerchant = z.infer<typeof ReviewMerchant>;

export const ReviewTransaction = z.object({
  id: z.string().uuid(),
  postedAt: z.string(),
  merchantName: z.string(),
  amountCents: z.number().int(),
  categoryName: z.string(),
  color: z.string(),
});
export type ReviewTransaction = z.infer<typeof ReviewTransaction>;

/** A top-level category with everything under it rolled up, vs its budgets. */
export const ReviewGroup = z.object({
  /** Null for the uncategorized bucket. */
  categoryId: z.string().uuid().nullable(),
  name: z.string(),
  color: z.string(),
  spentCents: z.number().int(),
  /** Budgets of every category in the group, prorated to the period. 0 = none. */
  budgetCents: z.number().int(),
  previousSpentCents: z.number().int(),
  /** Mean of the three periods before this one (null for yearly reviews). */
  averageCents: z.number().int().nullable(),
  children: z.array(
    z.object({
      categoryId: z.string().uuid(),
      name: z.string(),
      color: z.string(),
      spentCents: z.number().int(),
      budgetCents: z.number().int(),
    }),
  ),
});
export type ReviewGroup = z.infer<typeof ReviewGroup>;

/** A budgeted category that went over in this period. */
export const ReviewOverBudget = z.object({
  categoryId: z.string().uuid(),
  name: z.string(),
  color: z.string(),
  spentCents: z.number().int(),
  budgetCents: z.number().int(),
  overCents: z.number().int(),
});
export type ReviewOverBudget = z.infer<typeof ReviewOverBudget>;

/** Where an open period is heading if spending keeps its pace so far. */
export const ReviewPace = z.object({
  elapsedDays: z.number().int(),
  totalDays: z.number().int(),
  projectedSpendingCents: z.number().int(),
  budgetCents: z.number().int(),
});
export type ReviewPace = z.infer<typeof ReviewPace>;

export const ReviewGuiltFree = z.object({
  userId: z.string().uuid(),
  displayName: z.string(),
  avatarColor: z.string().nullable(),
  spentCents: z.number().int(),
  /** The person's weekly amount over the period. */
  budgetCents: z.number().int(),
  count: z.number().int(),
});
export type ReviewGuiltFree = z.infer<typeof ReviewGuiltFree>;

export const ReviewUnusual = ReviewTransaction.extend({
  /** Plain-language reason, e.g. "4× a typical Groceries charge". */
  reason: z.string(),
});
export type ReviewUnusual = z.infer<typeof ReviewUnusual>;

/** Transactions waiting to be sorted: uncategorized or parked in "Everything Else". */
export const ReviewCleanup = z.object({
  categoryId: z.string().uuid().nullable(),
  name: z.string(),
  count: z.number().int(),
  spentCents: z.number().int(),
});
export type ReviewCleanup = z.infer<typeof ReviewCleanup>;

export const ReviewAccount = z.object({
  id: z.string().uuid(),
  name: z.string(),
  type: z.string(),
  /** Balance at the start of the period, rebuilt from transactions. */
  startCents: z.number().int(),
  endCents: z.number().int(),
});
export type ReviewAccount = z.infer<typeof ReviewAccount>;

/**
 * A weekly, monthly or yearly finance review — the data behind the presenter
 * slideshow. Covers [start, end); `previous` is the same-length period just
 * before it, for "vs last week/month/year" comparisons.
 */
export const PeriodReview = ReviewTotals.extend({
  period: ReviewPeriod,
  start: z.string(),
  /** Exclusive end date. */
  end: z.string(),
  savingsRate: z.number().nullable(),
  previous: ReviewTotals,
  /** Mean of the (up to) three periods before this one that have data; null for yearly reviews or no history. */
  average: ReviewTotals.nullable(),
  /** Spending by category, largest first, with the previous period's figure. */
  categories: z.array(CategorySpend.extend({ previousSpentCents: z.number().int() })),
  /** Spending rolled up to top-level categories, largest first. */
  groups: z.array(ReviewGroup),
  overBudget: z.array(ReviewOverBudget),
  /** Null once the period is over. */
  pace: ReviewPace.nullable(),
  topMerchants: z.array(ReviewMerchant),
  largestPurchases: z.array(ReviewTransaction),
  unusual: z.array(ReviewUnusual),
  /** Big one-time events (weddings, travel, school), kept apart from everyday spending. */
  oneOffs: z.array(CategorySpend),
  guiltFree: z.array(ReviewGuiltFree),
  cleanup: z.array(ReviewCleanup),
  /** Spending in the giving funds' categories. */
  givingCents: z.number().int(),
  accounts: z.array(ReviewAccount),
  netWorth: z.object({
    startCents: z.number().int(),
    endCents: z.number().int(),
    /** Yearly reviews: net worth at the end of each month so far. */
    byMonth: z.array(z.number().int()),
  }),
  /** One entry per day of the period, zero-filled (empty for yearly reviews). */
  dailySpending: z.array(z.object({ date: z.string(), spentCents: z.number().int() })),
  /** Yearly reviews: one row per month. Empty otherwise. */
  months: z.array(MonthSummary),
  /** Yearly reviews: what the subscriptions found today cost per year. */
  subscriptions: z
    .object({
      yearlyCents: z.number().int(),
      top: z.array(z.object({ name: z.string(), yearlyCents: z.number().int() })),
    })
    .nullable(),
});
export type PeriodReview = z.infer<typeof PeriodReview>;

/**
 * AI notes on a review: what went well, what to watch, and what to do next.
 * For weekly/monthly reviews the concerns + suggestions are the "what to talk
 * about" list. Null fields when AI is off or unreachable.
 */
export const ReviewInsights = z.object({
  summary: z.string().nullable(),
  wins: z.array(z.string()),
  concerns: z.array(z.string()),
  suggestions: z.array(z.string()),
});
export type ReviewInsights = z.infer<typeof ReviewInsights>;
