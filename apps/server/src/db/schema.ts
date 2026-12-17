import type { PreIncome, TaxProfile } from "@vault/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// Single-file schema on purpose: drizzle-kit's config loader requires a file
// with no relative imports, and one file also keeps cross-table references
// (FKs) trivially cycle-free. Sections below mirror docs/database-schema.md.

// ── identity ──

// Emails are normalized to lowercase in the auth service before insert/query,
// so plain text + unique gives citext semantics without the extension
// dependency (keeps embedded/test Postgres and future providers simple).
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name").notNull(),
  avatarColor: text("avatar_color").notNull(),
  /** Profile picture as a small data: URL (the app crops it to 256×256). */
  avatarImage: text("avatar_image"),
  /** Per-person preferences that follow them across devices (dashboard layout…). */
  preferences: jsonb("preferences").$type<Record<string, unknown>>().notNull().default({}),
  role: text("role", { enum: ["owner", "member"] }).notNull(),
  /** Base32 TOTP secret. Set during 2FA setup; kept even while pending enable. */
  totpSecret: text("totp_secret"),
  /** True once the user has confirmed a code — login then requires TOTP. */
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  /** Wrong passwords / 2FA codes since the last success or lockout. */
  failedLoginCount: integer("failed_login_count").notNull().default(0),
  /** Sign-in refused until this time (account lockout). */
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deviceSessions = pgTable(
  "device_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceName: text("device_name").notNull(),
    platform: text("platform", {
      enum: ["windows", "macos", "linux", "ios", "android"],
    }).notNull(),
    refreshTokenHash: text("refresh_token_hash").notNull(),
    ipAddress: inet("ip_address"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The approved device this session belongs to; null for sessions that predate device approval. */
    trustedDeviceId: uuid("trusted_device_id"),
  },
  (t) => [
    index("device_sessions_user_id_idx")
      .on(t.userId)
      .where(sql`${t.revokedAt} is null`),
  ],
);

// Biometric sign-in keys: one per enrolled device. The desktop app keeps the
// raw `<id>.<secret>` in the OS keychain and only sends it after a local
// Windows Hello / Touch ID / fingerprint check; only the argon2 hash lives
// here. Bound to the approved device that enrolled it. Revocable from
// Settings, and gone with the user or the device.
export const deviceKeys = pgTable(
  "device_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceName: text("device_name").notNull(),
    platform: text("platform", {
      enum: ["windows", "macos", "linux", "ios", "android"],
    }).notNull(),
    secretHash: text("secret_hash").notNull(),
    /** Null only for keys enrolled before binding; bound on their next use. */
    trustedDeviceId: uuid("trusted_device_id").references(() => trustedDevices.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("device_keys_user_id_idx").on(t.userId)],
);

// Device approval (ADR-0009). Each install keeps a random device id + secret
// for this server (OS keychain); a device must be approved — from a trusted
// device by number matching, or on the server console — before it can sign
// in. Only the argon2 hash of the secret is stored.
export const trustedDevices = pgTable(
  "trusted_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").notNull(),
    secretHash: text("secret_hash").notNull(),
    deviceName: text("device_name").notNull(),
    platform: text("platform", { enum: ["windows", "macos", "linux", "ios", "android"] }).notNull(),
    status: text("status", { enum: ["pending", "approved", "denied"] }).notNull(),
    /** 6-digit number-matching code while pending. */
    approvalCode: text("approval_code"),
    codeAttempts: integer("code_attempts").notNull().default(0),
    requestIp: inet("request_ip"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    /** Pending requests lapse; also bounds how long an approval waits to be picked up. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedVia: text("approved_via", {
      enum: ["device", "console", "bootstrap", "existing-session", "device-key"],
    }),
    approvedBy: uuid("approved_by"),
    /** Approved from a sign-in request: the waiting device may collect one session. */
    loginReady: boolean("login_ready").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("trusted_devices_user_device_idx").on(t.userId, t.deviceId)],
);

// Pending invitations for new household members. The raw token is emailed;
// only its argon2 hash is stored. Rows are deleted once accepted or expired.
export const memberInvites = pgTable(
  "member_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    role: text("role", { enum: ["owner", "member"] }).notNull().default("member"),
    tokenHash: text("token_hash").notNull(),
    invitedByUserId: uuid("invited_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  },
  (t) => [index("member_invites_email_idx").on(t.email)],
);

// The owner's own mailbox, so invitations come from their address. Singleton
// (like ai_settings). `password` is encrypted and never returned by any endpoint.
export const ownerEmail = pgTable("owner_email", {
  id: boolean("id")
    .primaryKey()
    .default(true)
    .$type<true>(),
  fromEmail: text("from_email").notNull(),
  host: text("host").notNull(),
  port: integer("port").notNull(),
  password: text("password").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Tiny key/value store for server-scoped state that isn't user data — e.g. the
// last software version we've already emailed the owner about.
export const appMeta = pgTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── categories ──

export const categories = pgTable("categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  icon: text("icon"),
  color: text("color").notNull(),
  parentCategoryId: uuid("parent_category_id").references(
    (): AnyPgColumn => categories.id,
    { onDelete: "set null" },
  ),
  /** Manual display order among siblings (same parent + kind); lower sorts first. */
  sortOrder: integer("sort_order").notNull().default(0),
  /** "expense" categories shape the spending Sankey; "income" ones are income sources. */
  kind: text("kind").notNull().default("expense"),
  isSystem: boolean("is_system").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── categorization rules ──
// User-defined keyword → category rules for local auto-categorization. The
// engine also learns merchant→category from history at runtime; only these
// explicit rules are persisted.

export const categorizationRules = pgTable("categorization_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Case-insensitive substring matched against a transaction's merchant name. */
  keyword: text("keyword").notNull(),
  categoryId: uuid("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "cascade" }),
  /** Higher wins when multiple rules match. */
  priority: integer("priority").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── bank connections (optional third-party aggregator linking) ──
// Off by default. "mock" fabricates local data (nothing leaves the server);
// "plaid" routes through Plaid under the owner's own keys (ADR-0007).

export const bankConnections = pgTable("bank_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  /** Provider's identifier for the linked item/login. */
  externalItemId: text("external_item_id").notNull(),
  /** Provider access token; null for the mock provider. */
  accessToken: text("access_token"),
  institutionName: text("institution_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  /** Where Plaid's /transactions/sync left off; null = from the beginning. */
  syncCursor: text("sync_cursor"),
  /** The bank needs the owner to sign in again (Plaid ITEM_LOGIN_REQUIRED etc.). */
  needsReconnect: boolean("needs_reconnect").notNull().default(false),
});

// Singleton settings row (mirrors ai_settings): whether bank linking is on,
// which provider, and the owner's Plaid credentials when provider = plaid.
export const bankSettings = pgTable("bank_settings", {
  id: boolean("id").primaryKey().default(true).$type<true>(),
  enabled: boolean("enabled").notNull().default(false),
  provider: text("provider", { enum: ["mock", "plaid"] }).notNull().default("mock"),
  plaidClientId: text("plaid_client_id"),
  plaidSecret: text("plaid_secret"),
  plaidEnv: text("plaid_env", { enum: ["sandbox", "production"] })
    .notNull()
    .default("sandbox"),
});

// ── accounts ──

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerUserId: uuid("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  type: text("type", {
    enum: [
      "checking",
      "savings",
      "credit_card",
      "investment",
      "loan",
      "mortgage",
      "other",
    ],
  }).notNull(),
  institution: text("institution"),
  mask: text("mask"),
  currency: text("currency").notNull().default("USD"),
  isLiability: boolean("is_liability").notNull().default(false),
  interestRate: numeric("interest_rate", { precision: 6, scale: 4 }),
  balanceCents: bigint("balance_cents", { mode: "number" }).notNull().default(0),
  /** Set when the account was created by a bank connection sync. */
  bankConnectionId: uuid("bank_connection_id").references(() => bankConnections.id, {
    onDelete: "set null",
  }),
  externalAccountId: text("external_account_id"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── transactions ──

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    postedAt: date("posted_at").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("USD"),
    merchantName: text("merchant_name").notNull(),
    description: text("description"),
    pending: boolean("pending").notNull().default(false),
    externalId: text("external_id"),
    notes: text("notes"),
    /**
     * Money moving between the household's own accounts (checking → savings,
     * paying a credit card). Neither income nor spending, so every total
     * leaves it out. Found automatically (lib/transfers.ts) or set by hand.
     */
    isTransfer: boolean("is_transfer").notNull().default(false),
    /** The person set isTransfer themselves; detection leaves the row alone. */
    transferManual: boolean("transfer_manual").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("transactions_account_id_idx").on(t.accountId, t.postedAt.desc()),
    index("transactions_category_id_idx").on(t.categoryId),
    uniqueIndex("transactions_dedupe_idx")
      .on(t.accountId, t.externalId)
      .where(sql`${t.externalId} is not null`),
    index("transactions_merchant_search_idx").using(
      "gin",
      sql`to_tsvector('simple', ${t.merchantName})`,
    ),
  ],
);

export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  transactionId: uuid("transaction_id")
    .notNull()
    .references(() => transactions.id, { onDelete: "cascade" }),
  filePath: text("file_path").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── budgets ──

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    // Amount is per this period. No DB constraint, so "weekly" needs no migration.
    period: text("period", { enum: ["monthly", "weekly"] }).notNull().default("monthly"),
    rollover: boolean("rollover").notNull().default(false),
    startsOn: date("starts_on").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("budgets_category_period_idx").on(t.categoryId, t.startsOn)],
);

// ── investments ──

export const investmentHoldings = pgTable(
  "investment_holdings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    name: text("name"),
    quantity: numeric("quantity", { precision: 20, scale: 6 }).notNull(),
    costBasisCents: bigint("cost_basis_cents", { mode: "number" }),
    // User-maintained current value: a privacy-first self-hosted app has no
    // market-data feed, so valuations are entered by hand, never fetched.
    marketValueCents: bigint("market_value_cents", { mode: "number" }).notNull().default(0),
    asOfDate: date("as_of_date").notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("investment_holdings_account_id_idx").on(t.accountId)],
);

// ── goals ──

export const savingsGoals = pgTable("savings_goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  targetCents: bigint("target_cents", { mode: "number" }).notNull(),
  savedCents: bigint("saved_cents", { mode: "number" }).notNull().default(0),
  /** Planned contribution per month — what the cash-flow Sankey routes here. */
  monthlyCents: bigint("monthly_cents", { mode: "number" }).notNull().default(0),
  linkedAccountId: uuid("linked_account_id").references(() => accounts.id, {
    onDelete: "set null",
  }),
  targetDate: date("target_date"),
  color: text("color").notNull(),
  note: text("note"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── bills ──
// Recurring bills the household tracks: when each is due, its amount, and how
// much has been set aside for it (a sinking fund). savedCents is tracked
// manually via contributions.

export const bills = pgTable("bills", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  savedCents: bigint("saved_cents", { mode: "number" }).notNull().default(0),
  /** Day of month the bill is due (1–31). */
  dueDay: integer("due_day").notNull().default(1),
  /** monthly | quarterly | yearly | weekly */
  cadence: text("cadence").notNull().default("monthly"),
  autopay: boolean("autopay").notNull().default(false),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
  color: text("color").notNull().default("#6f8ef2"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Detected subscriptions marked "not a subscription". Detection is a guess, so
// a wrong one has to be dismissable; keyed by the normalized merchant name so
// the dismissal survives new charges from the same merchant.
export const subscriptionDismissals = pgTable("subscription_dismissals", {
  merchantKey: text("merchant_key").primaryKey(),
  merchantName: text("merchant_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── giving ──
// Money leaving the household on purpose: recurring giving (tithe, charities,
// sponsorships) and gift sinking funds saved up for a specific occasion. Both
// live in one table because they answer the same question on the Sankey — where
// is money going that isn't spending on ourselves — and differ only in whether
// there's a target to save toward.

export const givingFunds = pgTable("giving_funds", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** "giving" = recurring outflow; "gift" = sinking fund for an occasion. */
  kind: text("kind", { enum: ["giving", "gift"] }).notNull().default("giving"),
  /** Who receives it — the charity, church, or person. */
  recipient: text("recipient"),
  /** Planned monthly outflow; drives this fund's branch on the Sankey. */
  monthlyCents: bigint("monthly_cents", { mode: "number" }).notNull().default(0),
  /** Set aside so far (manual, like bills). Linked accounts override it. */
  savedCents: bigint("saved_cents", { mode: "number" }).notNull().default(0),
  /** Gift funds save toward this; null for open-ended recurring giving. */
  targetCents: bigint("target_cents", { mode: "number" }),
  /** Birthday, holiday, wedding — when a gift fund needs to be ready. */
  occasionDate: date("occasion_date"),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
  color: text("color").notNull().default("#b47ef0"),
  note: text("note"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── debt plan ──
// Single-row (id = 1) persisted state for the "Get out of debt" planner so the
// gear-window edits survive reloads and the cash-flow Sankey can read the same
// numbers. `overrides` is keyed by liability accountId; `manual` holds debts the
// user typed in that aren't backed by an account.

type DebtOverride = { name?: string; balanceCents?: number; apr?: number; minCents?: number };
type ManualDebt = { id: string; name: string; balanceCents: number; apr: number; minCents: number };

export const debtPlan = pgTable("debt_plan", {
  id: integer("id").primaryKey().default(1),
  extraCents: bigint("extra_cents", { mode: "number" }).notNull().default(20000),
  strategy: text("strategy").notNull().default("avalanche"),
  overrides: jsonb("overrides").$type<Record<string, DebtOverride>>().notNull().default({}),
  manual: jsonb("manual").$type<ManualDebt[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Single-row (id = 1) budget-planner state: the fixed monthly income the user
// allocates across category budgets on the budget-planner Sankey.
export const budgetPlan = pgTable("budget_plan", {
  id: integer("id").primaryKey().default(1),
  plannedIncomeCents: bigint("planned_income_cents", { mode: "number" }).notNull().default(0),
  // Taxes and deductions drawn before income on the Sankeys (PreIncome).
  preIncome: jsonb("pre_income").$type<PreIncome>().notNull().default({ items: [], useEstimate: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Savings buckets: a savings (or any asset) account's balance divided into
// named parts — Emergency, Vacation… The buckets' amounts are an allocation of
// the real balance; whatever isn't allocated is "unassigned". A bucket can
// stand behind a savings goal, which then shows the bucket as its progress.
export const savingsBuckets = pgTable(
  "savings_buckets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    allocatedCents: bigint("allocated_cents", { mode: "number" }).notNull().default(0),
    targetCents: bigint("target_cents", { mode: "number" }),
    goalId: uuid("goal_id").references(() => savingsGoals.id, { onDelete: "set null" }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("savings_buckets_account_idx").on(t.accountId, t.sortOrder)],
);

// Single-row (id = 1) household tax profile: earners' gross pay, pre-tax
// deductions, filing status and location. The take-home estimate is
// computed from it with the shared tax engine, never stored.
export const taxProfile = pgTable("tax_profile", {
  id: integer("id").primaryKey().default(1),
  profile: jsonb("profile").$type<TaxProfile>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── reports ──

export const monthlyReportSnapshots = pgTable("monthly_report_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  month: date("month").notNull().unique(),
  incomeCents: bigint("income_cents", { mode: "number" }).notNull(),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  savedCents: bigint("saved_cents", { mode: "number" }).notNull(),
  aiSummary: text("ai_summary"),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── ai ──

// Singleton row: primary key is a bool constrained to true, so at most one row
// can ever exist. AI is OFF by default — the owner picks a provider and
// supplies credentials in Settings before anything is sent anywhere.
export const aiSettings = pgTable("ai_settings", {
  id: boolean("id")
    .primaryKey()
    .default(true)
    .$type<true>(),
  provider: text("provider", { enum: ["ollama", "local_openai", "openai", "anthropic"] })
    .notNull()
    .default("ollama"),
  model: text("model").notNull().default("llama3.1:8b"),
  // Cloud API key (openai/anthropic). Never returned by any endpoint.
  apiKey: text("api_key"),
  // Ollama base URL; also an optional OpenAI-compatible endpoint override.
  baseUrl: text("base_url").notNull().default("http://ollama:11434"),
  enabled: boolean("enabled").notNull().default(false),
  // Quality-level → model map as JSON, e.g. {"low":"llama3.2:1b",...}. The app
  // requests a quality; the model manager resolves it to a model.
  qualityModels: text("quality_models").notNull().default("{}"),
  // Show the underlying model name next to the quality level in the UI.
  showModelNames: boolean("show_model_names").notNull().default(false),
});

export const aiConversations = pgTable("ai_conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ai_messages_conversation_id_idx").on(t.conversationId, t.createdAt),
  ],
);

/** A change the assistant proposed — see modules/ai/actions.ts. */
export const aiActions = pgTable(
  "ai_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => aiMessages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The AiAction JSON the model emitted (validated). */
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    status: text("status", { enum: ["pending", "applied", "rejected", "failed"] })
      .notNull()
      .default("pending"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [index("ai_actions_conversation_id_idx").on(t.conversationId, t.createdAt)],
);

// ── meetings ──

/** A recorded finance meeting. Audio is transcribed chunk by chunk and never stored. */
export const meetings = pgTable(
  "meetings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    status: text("status", { enum: ["recording", "summarizing", "ready", "failed"] })
      .notNull()
      .default("recording"),
    transcript: text("transcript").notNull().default(""),
    /** Highest clip number already transcribed, so a retried clip isn't added twice. */
    lastChunkSeq: integer("last_chunk_seq").notNull().default(-1),
    /** The AI's notes (action items live in meeting_action_items so they can be ticked off). */
    summary: jsonb("summary").$type<{
      summary: string;
      decisions: string[];
      notes: string;
      followUps: string[];
    }>(),
    summaryError: text("summary_error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    durationSeconds: integer("duration_seconds"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("meetings_started_at_idx").on(t.startedAt)],
);

export const meetingActionItems = pgTable(
  "meeting_action_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    text: text("text").notNull(),
    owner: text("owner"),
    due: date("due"),
    done: boolean("done").notNull().default(false),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [index("meeting_action_items_meeting_idx").on(t.meetingId)],
);
