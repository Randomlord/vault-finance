import type { BudgetWithSpend, Category } from "@vault/shared";

export interface BudgetGroup {
  /** The top-level category the budgets sit under (undefined if unknown). */
  group: Category | undefined;
  budgets: BudgetWithSpend[];
  /** Month totals: weekly budgets count their monthly equivalent. */
  limitCents: number;
  spentCents: number;
}

/**
 * Budgets gathered under their top-level category, the way a budget sheet has
 * sections (Housing, Transportation, …). Groups and the budgets inside them
 * follow the category order set in Settings.
 */
export function groupBudgets(budgets: BudgetWithSpend[], categories: Category[]): BudgetGroup[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const rootOf = (id: string): Category | undefined => {
    let cat = byId.get(id);
    const seen = new Set<string>();
    while (cat?.parentCategoryId && !seen.has(cat.id)) {
      seen.add(cat.id);
      const parent = byId.get(cat.parentCategoryId);
      if (!parent) break;
      cat = parent;
    }
    return cat;
  };
  const groups = new Map<string, BudgetGroup>();
  for (const b of budgets) {
    const root = rootOf(b.categoryId);
    const key = root?.id ?? b.categoryId;
    const g = groups.get(key) ?? { group: root, budgets: [], limitCents: 0, spentCents: 0 };
    g.budgets.push(b);
    g.limitCents += b.amountCents;
    g.spentCents += b.spentCents;
    groups.set(key, g);
  }
  const order = (c: Category | undefined) => c?.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const list = [...groups.values()].sort((a, b) => order(a.group) - order(b.group));
  for (const g of list) g.budgets.sort((a, b) => order(byId.get(a.categoryId)) - order(byId.get(b.categoryId)));
  return list;
}
