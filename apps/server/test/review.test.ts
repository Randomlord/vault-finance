import { describe, expect, it } from "vitest";
import {
  budgetForRange,
  buildGroups,
  findUnusual,
  oneOffCategoryIds,
  overBudget,
  pace,
  parseInsights,
  reviewBounds,
  rootsOf,
} from "../src/modules/reports/review.js";

/** Pure review computations (the loader is covered by review.e2e.test.ts). */

const cat = (id: string, name: string, parent: string | null = null, kind = "expense") => ({
  id,
  name,
  parentCategoryId: parent,
  kind,
  color: "#000000",
  icon: null,
  sortOrder: 0,
  isSystem: false,
  createdAt: new Date(),
});

// UUID-shaped ids aren't needed by the pure helpers; short names read better.
const CATS = [
  cat("food", "Food & Fun"),
  cat("groc", "Groceries", "food"),
  cat("dine", "Dining Out", "food"),
  cat("coffee", "Coffee", "dine"),
  cat("other", "Debt & Other"),
  cat("wed", "Wedding", "other"),
  cat("travel", "Travel", "food"),
  cat("salary", "Salary", null, "income"),
];

describe("reviewBounds", () => {
  it("snaps years to Jan 1 with the year before as previous", () => {
    expect(reviewBounds("year", "2025-06-14")).toEqual({ start: "2025-01-01", end: "2026-01-01", prevStart: "2024-01-01" });
  });
  it("snaps months and keeps week starts", () => {
    expect(reviewBounds("month", "2026-03-20")).toEqual({ start: "2026-03-01", end: "2026-04-01", prevStart: "2026-02-01" });
    expect(reviewBounds("week", "2026-12-27")).toEqual({ start: "2026-12-27", end: "2027-01-03", prevStart: "2026-12-20" });
  });
  it("defaults a week to this Monday", () => {
    expect(reviewBounds("week", undefined, new Date("2026-12-16T12:00:00Z")).start).toBe("2026-12-14");
  });
});

describe("category tree", () => {
  it("finds each category's top-level group, any depth", () => {
    const roots = rootsOf(CATS);
    expect(roots.get("coffee")).toBe("food");
    expect(roots.get("food")).toBe("food");
  });
  it("survives a parent cycle", () => {
    const roots = rootsOf([cat("a", "A", "b"), cat("b", "B", "a")]);
    expect(["a", "b"]).toContain(roots.get("a"));
  });
});

describe("budgetForRange", () => {
  const rows = [
    { categoryId: "groc", amountCents: 60_000, period: "monthly" as const, startsOn: "2026-01-01" },
    { categoryId: "groc", amountCents: 90_000, period: "monthly" as const, startsOn: "2026-03-01" },
    { categoryId: "dine", amountCents: 7_000, period: "weekly" as const, startsOn: "2026-01-01" },
  ];
  it("uses the latest row started by each month", () => {
    expect(budgetForRange(rows, "2026-02-01", "2026-03-01").get("groc")).toBe(60_000);
    expect(budgetForRange(rows, "2026-03-01", "2026-04-01").get("groc")).toBe(90_000);
  });
  it("gives a weekly budget its own amount for a week, even across months", () => {
    expect(budgetForRange(rows, "2026-03-30", "2026-04-06").get("dine")).toBe(7_000);
  });
  it("uses a category's first budget for months before it began", () => {
    expect(budgetForRange(rows, "2025-06-01", "2025-07-01").get("groc")).toBe(60_000);
  });
  it("adds up a year month by month", () => {
    const y26 = budgetForRange(rows, "2026-01-01", "2027-01-01");
    expect(y26.get("groc")).toBe(2 * 60_000 + 10 * 90_000);
    expect(y26.get("dine")).toBe(Math.round((7_000 * 365) / 7));
  });
});

describe("buildGroups", () => {
  const spend = new Map<string | null, number>([
    ["groc", 40_000],
    ["coffee", 2_000],
    ["dine", 8_000],
    ["wed", 500_000],
    [null, 3_000],
  ]);
  const prev = new Map<string | null, number>([["groc", 30_000]]);
  const budget = new Map([
    ["groc", 50_000],
    ["dine", 5_000],
  ]);
  const groups = buildGroups(CATS, spend, prev, null, budget);

  it("rolls every level up into its top-level group", () => {
    const food = groups.find((g) => g.categoryId === "food")!;
    expect(food.spentCents).toBe(50_000);
    expect(food.budgetCents).toBe(55_000);
    expect(food.previousSpentCents).toBe(30_000);
    expect(food.averageCents).toBeNull();
    // Coffee sits under Dining Out, so it counts in Dining Out's child row.
    expect(food.children.find((c) => c.categoryId === "dine")!.spentCents).toBe(10_000);
  });
  it("adds an Uncategorized group and leaves income out", () => {
    expect(groups.find((g) => g.categoryId === null)!.spentCents).toBe(3_000);
    expect(groups.some((g) => g.name === "Salary")).toBe(false);
  });
  it("sorts the largest group first", () => {
    expect(groups[0]!.categoryId).toBe("other");
  });
});

describe("overBudget", () => {
  it("judges each budget on its own category plus unbudgeted ones under it", () => {
    const spend = new Map<string | null, number>([
      ["groc", 60_000],
      ["dine", 3_000],
      ["coffee", 4_000],
    ]);
    const over = overBudget(CATS, spend, new Map([["groc", 50_000], ["dine", 5_000], ["food", 1_000]]));
    expect(over.map((o) => [o.categoryId, o.overCents])).toEqual([
      ["groc", 10_000],
      ["dine", 2_000],
    ]);
  });
});

describe("pace", () => {
  it("projects an open period and stays quiet for a closed one", () => {
    expect(pace("2026-12-01", "2027-01-01", "2026-12-10", 100_000, 250_000)).toEqual({
      elapsedDays: 10,
      totalDays: 31,
      projectedSpendingCents: 310_000,
      budgetCents: 250_000,
    });
    expect(pace("2026-11-01", "2026-12-01", "2026-12-10", 1, 1)).toBeNull();
  });
});

describe("oneOffCategoryIds", () => {
  it("matches the category or any ancestor by name", () => {
    const ids = oneOffCategoryIds([...CATS, cat("flights", "Flights", "travel")]);
    expect([...ids].sort()).toEqual(["flights", "travel", "wed"]);
  });
});

describe("findUnusual", () => {
  const label = (id: string | null) => ({ name: id ?? "Uncategorized", color: "#000" });
  const t = (id: string, cents: number, categoryId: string | null) => ({
    id,
    postedAt: "2026-12-05",
    merchantName: `M${id}`,
    amountCents: -cents,
    categoryId,
  });
  it("flags charges well above the category's typical one", () => {
    const typical = new Map<string | null, { median: number; count: number }>([["groc", { median: 8_000, count: 12 }]]);
    const out = findUnusual([t("1", 32_000, "groc"), t("2", 9_000, "groc"), t("3", 60_000, null), t("4", 4_000, null)], typical, label, 5);
    expect(out.map((u) => u.id)).toEqual(["1", "3"]);
    expect(out[0]!.reason).toBe("4× a typical groc charge");
  });
  it("leaves regular merchants' big charges alone and shows a merchant once", () => {
    const rent = { ...t("5", 185_000, "rent"), merchantName: "Landlord" };
    const twice = [t("6", 70_000, null), { ...t("7", 80_000, null), merchantName: "M6" }];
    const out = findUnusual([rent, ...twice], new Map(), label, 5, new Set(["landlord"]));
    expect(out.map((u) => u.id)).toEqual(["7"]);
  });
});

describe("parseInsights", () => {
  it("reads the sectioned format, tolerating markdown", () => {
    const text = `**SUMMARY:** You saved 20% this month.
WINS:
- Groceries came in under budget
* Paid off the Visa
## Concerns
1. Dining out is up 40%
SUGGESTIONS:
- Set a $300 dining cap`;
    expect(parseInsights(text)).toEqual({
      summary: "You saved 20% this month.",
      wins: ["Groceries came in under budget", "Paid off the Visa"],
      concerns: ["Dining out is up 40%"],
      suggestions: ["Set a $300 dining cap"],
    });
  });
  it("treats unformatted text as the summary", () => {
    expect(parseInsights("A calm month.").summary).toBe("A calm month.");
  });
});
