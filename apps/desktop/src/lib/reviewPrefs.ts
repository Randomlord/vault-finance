import type { ReviewPeriod } from "@vault/shared";

/**
 * What the weekly / monthly finance review presents, chosen in Settings →
 * Finance reviews. Kept per device (like the theme) — it's a viewing
 * preference, not household data.
 */

export const REVIEW_SLIDES = [
  "overview",
  "months",
  "budgets",
  "categories",
  "movers",
  "oneoffs",
  "daily",
  "merchants",
  "largest",
  "unusual",
  "guiltfree",
  "bills",
  "goals",
  "networth",
  "giving",
  "ai",
] as const;
export type ReviewSlideId = (typeof REVIEW_SLIDES)[number];

export const REVIEW_SLIDE_LABELS: Record<ReviewSlideId, { title: string; hint: string }> = {
  overview: { title: "Overview", hint: "Income, spending and saved, vs the period before and your usual" },
  months: { title: "Month by month", hint: "Yearly review: income vs spending each month" },
  budgets: { title: "Budget vs actual", hint: "Each spending group against its budgets, and what went over" },
  categories: { title: "Spending by category", hint: "Pie chart of where it went" },
  movers: { title: "Biggest changes", hint: "Categories that rose or fell most vs the period before" },
  oneoffs: { title: "One-time events", hint: "Weddings, travel, school — apart from everyday spending" },
  daily: { title: "Day by day", hint: "A bar for each day's spending" },
  merchants: { title: "Top merchants", hint: "Where the money went most often" },
  largest: { title: "Largest purchases", hint: "The biggest single charges" },
  unusual: { title: "Worth a look", hint: "Unusual charges and transactions still to sort" },
  guiltfree: { title: "Guilt-free money", hint: "What each person spent of theirs" },
  bills: { title: "Upcoming bills", hint: "What's due before the next review" },
  goals: { title: "Goals and buckets", hint: "Savings goals and bucket balances" },
  networth: { title: "Net worth", hint: "Account balances at the start and end" },
  giving: { title: "Giving and subscriptions", hint: "What you gave, and what subscriptions cost a year" },
  ai: { title: "AI notes", hint: "What to talk about, or the year's wins, concerns and goals (AI on)" },
};

export interface ReviewPrefs {
  defaultPeriod: ReviewPeriod;
  weekStartsOn: "monday" | "sunday";
  /** Presentation order; disabled slides are skipped. */
  slides: { id: ReviewSlideId; enabled: boolean }[];
  /** Show "vs last week/month" deltas. */
  compare: boolean;
  /** 0 = advance manually. */
  autoAdvanceSeconds: number;
  /** Open the presenter straight into full screen. */
  startFullscreen: boolean;
}

export const DEFAULT_REVIEW_PREFS: ReviewPrefs = {
  defaultPeriod: "month",
  weekStartsOn: "monday",
  slides: REVIEW_SLIDES.map((id) => ({ id, enabled: true })),
  compare: true,
  autoAdvanceSeconds: 0,
  startFullscreen: false,
};

/** Parse stored prefs, tolerating old/partial/garbled values; new slides are appended enabled. */
export function parseReviewPrefs(raw: string | null): ReviewPrefs {
  if (!raw) return DEFAULT_REVIEW_PREFS;
  let v: Partial<ReviewPrefs>;
  try {
    v = JSON.parse(raw) as Partial<ReviewPrefs>;
  } catch {
    return DEFAULT_REVIEW_PREFS;
  }
  const known = new Set<string>(REVIEW_SLIDES);
  const seen = new Set<string>();
  const slides = (Array.isArray(v.slides) ? v.slides : [])
    .filter((s) => s && known.has(s.id) && !seen.has(s.id) && seen.add(s.id))
    .map((s) => ({ id: s.id, enabled: s.enabled !== false }));
  for (const id of REVIEW_SLIDES) if (!seen.has(id)) slides.push({ id, enabled: true });
  return {
    defaultPeriod: v.defaultPeriod === "week" || v.defaultPeriod === "year" ? v.defaultPeriod : "month",
    weekStartsOn: v.weekStartsOn === "sunday" ? "sunday" : "monday",
    slides,
    compare: v.compare !== false,
    autoAdvanceSeconds:
      typeof v.autoAdvanceSeconds === "number" && v.autoAdvanceSeconds > 0
        ? Math.min(120, Math.round(v.autoAdvanceSeconds))
        : 0,
    startFullscreen: v.startFullscreen === true,
  };
}

export const PERIOD_OPTIONS: { value: ReviewPeriod; label: string }[] = [
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
  { value: "year", label: "Yearly" },
];

/** Word for the period before, as in "vs last month". */
export const PREV_WORD: Record<ReviewPeriod, string> = { week: "last week", month: "last month", year: "last year" };

/**
 * Periods to pick from in the review launcher, newest first: 12 weeks,
 * 24 months or 6 years. The first full period before this one is the
 * suggested pick — except in December, when this year is the one to review.
 */
export function recentPeriods(
  period: ReviewPeriod,
  today: Date,
  weekStartsOn: ReviewPrefs["weekStartsOn"],
): { options: { start: string; label: string }[]; suggested: string } {
  const current = periodStart(period, today, weekStartsOn);
  const count = period === "week" ? 12 : period === "month" ? 24 : 6;
  const near = { week: ["This week", "Last week"], month: ["This month", "Last month"], year: ["This year", "Last year"] }[period];
  const options = Array.from({ length: count }, (_, i) => {
    const start = shiftPeriod(period, current, -i);
    const label = periodLabel(period, start);
    return { start, label: i < 2 ? `${near[i]} (${label})` : label };
  });
  const suggested = period === "year" && today.getUTCMonth() === 11 ? options[0]!.start : options[1]!.start;
  return { options, suggested };
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** First day of the period containing `day` (UTC, matching the server). */
export function periodStart(
  period: ReviewPeriod,
  day: Date,
  weekStartsOn: ReviewPrefs["weekStartsOn"],
): string {
  if (period === "year") return `${isoDay(day).slice(0, 4)}-01-01`;
  if (period === "month") return `${isoDay(day).slice(0, 7)}-01`;
  const offset = weekStartsOn === "monday" ? (day.getUTCDay() + 6) % 7 : day.getUTCDay();
  const d = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - offset));
  return isoDay(d);
}

/** Step a period start forward/back by whole periods. */
export function shiftPeriod(period: ReviewPeriod, start: string, by: number): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const next =
    period === "year"
      ? new Date(Date.UTC(y + by, 0, 1))
      : period === "month"
        ? new Date(Date.UTC(y, m - 1 + by, 1))
        : new Date(Date.UTC(y, m - 1, d + 7 * by));
  return isoDay(next);
}

/** "Week of Oct 13 – 19, 2026" / "October 2026" / "2026". */
export function periodLabel(period: ReviewPeriod, start: string): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  if (period === "year") return String(y);
  const first = new Date(Date.UTC(y, m - 1, d));
  if (period === "month") {
    return first.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
  }
  const last = new Date(Date.UTC(y, m - 1, d + 6));
  const fmt = (x: Date, opts: Intl.DateTimeFormatOptions) =>
    x.toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
  return `Week of ${fmt(first, { month: "short", day: "numeric" })} – ${fmt(last, {
    month: last.getUTCMonth() === first.getUTCMonth() ? undefined : "short",
    day: "numeric",
    year: "numeric",
  })}`;
}
