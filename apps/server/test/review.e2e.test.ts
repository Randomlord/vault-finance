import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PeriodReview } from "@vault/shared";
import EmbeddedPostgres from "embedded-postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp as buildApp } from "./helpers/test-app.js";
import { loadConfig } from "../src/config.js";

/** GET /reports/review for weeks, months and years, on fixed past dates. */

const PG_PORT = 55650;
let pg: EmbeddedPostgres;
let app: FastifyInstance;
let dataDir: string;
let pgDir: string;
let auth: { authorization: string };
const ids: Record<string, string> = {};

async function post(url: string, payload: unknown) {
  const res = await app.inject({ method: "POST", url: `/api/v1${url}`, headers: auth, payload: payload as object });
  if (res.statusCode >= 300) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
  return res.json();
}

async function review(query: string): Promise<PeriodReview> {
  const res = await app.inject({ method: "GET", url: `/api/v1/reports/review?${query}`, headers: auth });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function balanceNow(): Promise<number> {
  const res = await app.inject({ method: "GET", url: "/api/v1/accounts", headers: auth });
  return (res.json().accounts as { id: string; balanceCents: number }[]).find((a) => a.id === ids.checking)!.balanceCents;
}

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "vault-review-data-"));
  pgDir = mkdtempSync(path.join(tmpdir(), "vault-review-pg-"));
  pg = new EmbeddedPostgres({ databaseDir: pgDir, user: "vault", password: "vault", port: PG_PORT, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("vault");
  app = await buildApp({
    config: loadConfig({
      DATABASE_URL: `postgres://vault:vault@localhost:${PG_PORT}/vault`,
      VAULT_TLS: "off",
      VAULT_DATA_DIR: dataDir,
      LOG_LEVEL: "error",
    } as NodeJS.ProcessEnv),
  });
  await app.inject({
    method: "POST",
    url: "/api/v1/setup/complete",
    payload: {
      ownerEmail: "sam@example.home",
      ownerPassword: "correct-horse-battery",
      ownerDisplayName: "Sam",
      aiConfig: { ollamaHost: "127.0.0.1", ollamaPort: 1, modelName: "x", enabled: false },
    },
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: "sam@example.home", password: "correct-horse-battery", deviceName: "Test", platform: "linux" },
  });
  auth = { authorization: `Bearer ${login.json().accessToken}` };

  const cats = await app.inject({ method: "GET", url: "/api/v1/categories", headers: auth });
  for (const c of cats.json().categories as { name: string; id: string }[]) ids[c.name] = c.id;

  // A Food group (Groceries moved under it), a Life group with Wedding and Tithe.
  ids.Food = (await post("/categories", { name: "Food", color: "#3ecf8e" })).id;
  await app.inject({ method: "PATCH", url: `/api/v1/categories/${ids.Groceries}`, headers: auth, payload: { parentCategoryId: ids.Food } });
  ids.Life = (await post("/categories", { name: "Life", color: "#9aa0ab" })).id;
  ids.Wedding = (await post("/categories", { name: "Wedding", color: "#ec6a9c", parentCategoryId: ids.Life })).id;
  ids.Tithe = (await post("/categories", { name: "Tithe", color: "#7c5cff", parentCategoryId: ids.Life })).id;
  await post("/giving", { name: "Church", categoryId: ids.Tithe, monthlyCents: 10_000 });
  await post("/budgets", { categoryId: ids.Groceries, amountCents: 40_000, month: "2025-01" });

  ids.checking = (await post("/accounts", { name: "Checking", type: "checking", balanceCents: 1_000_000 })).id;

  const t = (postedAt: string, amountCents: number, categoryId: string | null, merchantName: string) =>
    post("/transactions", { accountId: ids.checking, pending: false, postedAt, amountCents, categoryId, merchantName });
  // Three ordinary months of groceries, then a big June with a wedding.
  for (const m of ["03", "04", "05"]) {
    await t(`2025-${m}-02`, 500_000, ids.Salary!, "Payroll");
    await t(`2025-${m}-10`, -30_000, ids.Groceries!, "Grocer");
    await t(`2025-${m}-20`, -6_000, ids.Groceries!, "Corner Shop");
  }
  await t("2025-06-02", 500_000, ids.Salary!, "Payroll");
  await t("2025-06-09", -45_000, ids.Groceries!, "Grocer");
  await t("2025-06-12", -70_000, ids.Groceries!, "Bulk Club"); // ~4× the usual (median) groceries charge
  await t("2025-06-14", -800_000, ids.Wedding!, "Venue");
  await t("2025-06-15", -10_000, ids.Tithe!, "Church");
  await t("2025-06-18", -2_500, null, "Mystery");
  await t("2025-06-19", -1_500, ids["Everything Else"]!, "Odd Shop");
  await t("2024-06-10", -20_000, ids.Groceries!, "Grocer");
});

afterAll(async () => {
  await app?.close();
  await pg?.stop();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(pgDir, { recursive: true, force: true });
});

describe("monthly review", () => {
  it("rolls spending into groups with budgets, averages and overages", async () => {
    const r = await review("period=month&start=2025-06-01");
    expect(r.spendingCents).toBe(45_000 + 70_000 + 800_000 + 10_000 + 2_500 + 1_500);
    const food = r.groups.find((g) => g.categoryId === ids.Food)!;
    expect(food.spentCents).toBe(115_000);
    expect(food.budgetCents).toBe(40_000);
    expect(food.previousSpentCents).toBe(36_000);
    expect(food.averageCents).toBe(36_000);
    expect(r.overBudget[0]).toMatchObject({ categoryId: ids.Groceries, overCents: 75_000 });
    expect(r.average?.spendingCents).toBe(36_000);
    expect(r.pace).toBeNull();
  });

  it("averages only the earlier months that have data", async () => {
    // April's three months before are Jan–Mar; only March has transactions.
    const r = await review("period=month&start=2025-04-01");
    expect(r.average?.spendingCents).toBe(36_000);
  });

  it("separates one-off events and flags unusual charges", async () => {
    const r = await review("period=month&start=2025-06-01");
    expect(r.oneOffs).toEqual([expect.objectContaining({ categoryId: ids.Wedding, spentCents: 800_000 })]);
    // The wedding is a one-off, not "unusual"; the bulk shop is.
    expect(r.unusual.map((u) => u.merchantName)).toEqual(["Bulk Club"]);
    expect(r.givingCents).toBe(10_000);
  });

  it("lists money waiting to be sorted", async () => {
    const r = await review("period=month&start=2025-06-01");
    expect(r.cleanup).toEqual([
      { categoryId: null, name: "Uncategorized", count: 1, spentCents: 2_500 },
      { categoryId: ids["Everything Else"], name: "Everything Else", count: 1, spentCents: 1_500 },
    ]);
  });

  it("rebuilds balances at the period's start and end", async () => {
    const r = await review("period=month&start=2025-06-01");
    const juneNet = 500_000 - 929_000;
    const checking = r.accounts.find((a) => a.id === ids.checking)!;
    // No transactions after June, so the end balance is today's.
    expect(checking.endCents).toBe(await balanceNow());
    expect(checking.startCents).toBe(checking.endCents - juneNet);
    expect(r.netWorth.endCents - r.netWorth.startCents).toBe(juneNet);
  });
});

describe("weekly review", () => {
  it("prorates monthly budgets to the week", async () => {
    const r = await review("period=week&start=2025-06-09");
    const food = r.groups.find((g) => g.categoryId === ids.Food)!;
    expect(food.spentCents).toBe(115_000);
    expect(food.budgetCents).toBe(Math.round((40_000 * 7) / 30));
    expect(r.dailySpending).toHaveLength(7);
  });
});

describe("yearly review", () => {
  it("covers the year month by month with last year to compare", async () => {
    const r = await review("period=year&start=2025-08-01");
    expect(r.start).toBe("2025-01-01");
    expect(r.end).toBe("2026-01-01");
    expect(r.months).toHaveLength(12);
    expect(r.months[5]).toMatchObject({ month: "2025-06", incomeCents: 500_000 });
    expect(r.previous.spendingCents).toBe(20_000);
    expect(r.average).toBeNull();
    expect(r.dailySpending).toEqual([]);
    expect(r.netWorth.byMonth).toHaveLength(12);
    expect(r.netWorth.byMonth[11]).toBe(await balanceNow());
    expect(r.netWorth.byMonth[4]! - r.netWorth.byMonth[5]!).toBe(429_000);
    expect(r.subscriptions).not.toBeNull();
    // Twelve months of the grocery budget.
    expect(r.groups.find((g) => g.categoryId === ids.Food)!.budgetCents).toBe(12 * 40_000);
  });

  it("returns empty AI notes when the assistant is off", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/reports/review/insights?period=year&start=2025-01-01", headers: auth });
    expect(res.json()).toEqual({ summary: null, wins: [], concerns: [], suggestions: [] });
  });
});
