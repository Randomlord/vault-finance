import type { BudgetWithSpend, Category } from "@vault/shared";
import { describe, expect, it } from "vitest";
import { groupBudgets } from "./budgetGroups.js";

const cat = (id: string, parent: string | null, sortOrder: number): Category =>
  ({ id, name: id, color: "#888888", parentCategoryId: parent, sortOrder, kind: "expense", icon: null, isSystem: false }) as Category;
const budget = (categoryId: string, amountCents: number, spentCents: number): BudgetWithSpend =>
  ({ id: `b-${categoryId}`, categoryId, amountCents, spentCents }) as BudgetWithSpend;

describe("groupBudgets", () => {
  const cats = [
    cat("housing", null, 1),
    cat("food", null, 0),
    cat("rent", "housing", 0),
    cat("utilities", "housing", 1),
    cat("groceries", "food", 1),
    cat("coffee", "food", 0),
    cat("deep", "coffee", 0),
  ];

  it("gathers budgets under their top-level category, in category order", () => {
    const groups = groupBudgets(
      [budget("utilities", 100, 50), budget("groceries", 400, 300), budget("rent", 1400, 1400), budget("deep", 10, 0)],
      cats,
    );
    expect(groups.map((g) => g.group?.id)).toEqual(["food", "housing"]);
    expect(groups[0]!.budgets.map((b) => b.categoryId)).toEqual(["deep", "groceries"]);
    expect(groups[1]!.budgets.map((b) => b.categoryId)).toEqual(["rent", "utilities"]);
    expect(groups[1]).toMatchObject({ limitCents: 1500, spentCents: 1450 });
  });

  it("keeps a budget on an unknown category in a group of its own, last", () => {
    const groups = groupBudgets([budget("gone", 5, 1), budget("rent", 1400, 0)], cats);
    expect(groups.map((g) => g.group?.id)).toEqual(["housing", undefined]);
  });
});
