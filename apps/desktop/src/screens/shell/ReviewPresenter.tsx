import { useKeepUnlocked } from "../../lib/autoLock.js";
import {
  formatCentsWhole,
  type Bill,
  type BucketAccount,
  type Goal,
  type PeriodReview,
  type ReviewInsights,
  type ReviewPeriod,
  type ReviewTotals,
} from "@vault/shared";
import { Button, PieChart, Segmented, Spinner } from "@vault/ui";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  PERIOD_OPTIONS,
  PREV_WORD,
  periodLabel,
  periodStart,
  shiftPeriod,
  type ReviewSlideId,
} from "../../lib/reviewPrefs.js";
import { TrendChart } from "./TrendChart.js";
import { useData } from "../../lib/useData.js";
import { MeetingRecordControl } from "./MeetingRecordControl.js";
import { useApp } from "../../state/store.js";

/**
 * The weekly / monthly / yearly finance review, presented as a full-window slideshow.
 * Which slides appear (and in what order) comes from Settings → Finance
 * reviews. Keys: ← → / Space to move, F for full screen, Esc to leave.
 */
export function ReviewPresenter({
  initialPeriod,
  initialStart,
  fullscreen: startFullscreen,
  onClose,
}: {
  initialPeriod: ReviewPeriod;
  /** First day of the period to open on (defaults to the current one). */
  initialStart?: string | undefined;
  fullscreen: boolean;
  onClose: () => void;
}) {
  // Presenting counts as activity (slides can auto-advance untouched).
  useKeepUnlocked();
  const client = useApp((s) => s.client);
  const platform = useApp((s) => s.platform);
  const prefs = useApp((s) => s.reviewPrefs);
  const aiVisible = useApp((s) => s.aiVisible);

  const [period, setPeriod] = useState<ReviewPeriod>(initialPeriod);
  const [start, setStart] = useState(
    () => initialStart ?? periodStart(initialPeriod, new Date(), prefs.weekStartsOn),
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(prefs.autoAdvanceSeconds > 0);
  const [fullscreen, setFullscreen] = useState(false);

  const currentStart = periodStart(period, new Date(), prefs.weekStartsOn);
  const isCurrent = start >= currentStart;

  const { data: review, loading, error } = useData<PeriodReview>(
    () => client.periodReview(period, start),
    [client, period, start],
  );
  // Current state (not per period): what's due next, and where goals and buckets stand.
  const { data: extras } = useData(
    async () => {
      const [bills, goals, buckets] = await Promise.all([
        client.bills().catch(() => null),
        client.goals().catch(() => null),
        client.buckets().catch(() => null),
      ]);
      return {
        bills: bills?.bills ?? [],
        goals: goals?.goals ?? [],
        buckets: (buckets?.accounts ?? []).filter((a) => a.buckets.length > 0),
      };
    },
    [client],
  );
  const wantsAi = aiVisible && prefs.slides.some((s) => s.id === "ai" && s.enabled);
  const { data: insights } = useData(
    () => (wantsAi ? client.reviewInsights(period, start).catch(() => null) : Promise.resolve(null)),
    [client, period, start, wantsAi],
  );

  // Enabled slides, minus any with nothing to show for this period.
  const slides = useMemo(() => {
    const year = period === "year";
    return prefs.slides
      .filter((s) => s.enabled)
      .map((s) => s.id)
      .filter((id) => {
        if (!review) return true;
        switch (id) {
          case "months":
            return year;
          case "daily":
          case "bills":
            return !year;
          case "budgets":
            return review.groups.length > 0;
          case "movers":
            return movers(review).length > 0;
          case "oneoffs":
            return review.oneOffs.length > 0;
          case "unusual":
            return review.unusual.length > 0 || review.cleanup.length > 0;
          case "guiltfree":
            return review.guiltFree.length > 0;
          case "goals":
            return (extras?.goals.length ?? 0) > 0 || (extras?.buckets.length ?? 0) > 0;
          case "networth":
            return review.accounts.length > 0;
          case "giving":
            return review.givingCents > 0 || (review.subscriptions?.yearlyCents ?? 0) > 0;
          case "ai":
            return !!insights && (!!insights.summary || insights.wins.length + insights.concerns.length + insights.suggestions.length > 0);
          default:
            return true;
        }
      });
  }, [prefs.slides, period, review, insights, extras]);
  const count = slides.length;
  const safeIndex = Math.min(index, Math.max(0, count - 1));

  const go = useCallback(
    (by: number) => setIndex((i) => Math.max(0, Math.min(count - 1, Math.min(i, count - 1) + by))),
    [count],
  );

  const toggleFullscreen = useCallback(async () => {
    const next = !fullscreen;
    try {
      await platform.setFullscreen(next);
      setFullscreen(next);
    } catch (err) {
      console.error("full screen toggle failed", err);
    }
  }, [fullscreen, platform]);

  const close = useCallback(async () => {
    if (fullscreen) await platform.setFullscreen(false).catch(() => {});
    onClose();
  }, [fullscreen, platform, onClose]);

  useEffect(() => {
    if (startFullscreen) void toggleFullscreen();
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The browser leaves full screen on its own Esc; keep our state honest.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && platform.kind === "browser") setFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [platform]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        go(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        go(-1);
      } else if (e.key === "Home") setIndex(0);
      else if (e.key === "End") setIndex(count - 1);
      else if (e.key.toLowerCase() === "f") void toggleFullscreen();
      else if (e.key === "Escape") void close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, count, toggleFullscreen, close]);

  // Auto-advance; stops on the last slide.
  useEffect(() => {
    if (!playing || prefs.autoAdvanceSeconds <= 0 || safeIndex >= count - 1) return;
    const t = window.setTimeout(() => go(1), prefs.autoAdvanceSeconds * 1000);
    return () => window.clearTimeout(t);
  }, [playing, prefs.autoAdvanceSeconds, safeIndex, count, go]);

  const changePeriod = (p: ReviewPeriod) => {
    setPeriod(p);
    setStart(periodStart(p, new Date(`${start}T00:00:00Z`), prefs.weekStartsOn));
    setIndex(0);
  };
  const stepPeriod = (by: number) => {
    setStart((s) => shiftPeriod(period, s, by));
    setIndex(0);
  };

  const slideId = slides[safeIndex];
  const label = periodLabel(period, start);
  const prevWord = PREV_WORD[period];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${PERIOD_OPTIONS.find((o) => o.value === period)!.label} finance review`}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        display: "flex",
        flexDirection: "column",
        background:
          "linear-gradient(160deg, var(--color-bg) 0%, color-mix(in srgb, var(--color-section) 35%, var(--color-bg)) 120%)",
        color: "var(--content-primary)",
        fontFamily: "var(--font-body)",
      }}
    >
      {/* Top bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          padding: "12px 20px",
          borderBottom: "1px solid var(--color-divider)",
        }}
      >
        <Segmented
          aria-label="Review period"
          options={PERIOD_OPTIONS}
          value={period}
          onChange={changePeriod}
        />
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Button variant="ghost" size="sm" icon="chevronLeft" aria-label={`Previous ${period}`} onClick={() => stepPeriod(-1)} />
          <span style={{ fontWeight: 600, minWidth: 0 }}>{label}</span>
          <Button
            variant="ghost"
            size="sm"
            icon="chevronRight"
            aria-label={`Next ${period}`}
            disabled={isCurrent}
            onClick={() => stepPeriod(1)}
          />
        </div>
        <div style={{ flex: 1 }} />
        {aiVisible && <MeetingRecordControl />}
        {prefs.autoAdvanceSeconds > 0 && (
          <Button
            variant="ghost"
            size="sm"
            icon={playing ? "pause" : "play"}
            onClick={() => setPlaying((p) => !p)}
          >
            {playing ? "Pause" : "Play"}
          </Button>
        )}
        <Button variant="ghost" size="sm" icon={fullscreen ? "shrink" : "expand"} onClick={() => void toggleFullscreen()}>
          {fullscreen ? "Exit full screen" : "Full screen"}
        </Button>
        <Button variant="secondary" size="sm" icon="close" onClick={() => void close()}>
          Close
        </Button>
      </div>

      {/* Slide */}
      <div
        style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", padding: "clamp(16px, 4vw, 48px)" }}
        onClick={(e) => {
          // Click the empty stage to advance, like a deck.
          if (e.target === e.currentTarget) go(1);
        }}
      >
        <div style={{ margin: "auto", width: "100%", maxWidth: 1040 }}>
          {error ? (
            <SlideFrame kicker={label} title="Couldn't load this review">
              <p className="text-muted">{error.message}</p>
            </SlideFrame>
          ) : !review || (loading && review.start !== start) ? (
            <div style={{ display: "grid", placeItems: "center", minHeight: 240 }}>
              <Spinner label="Loading review" />
            </div>
          ) : count === 0 ? (
            <SlideFrame kicker={label} title="No slides selected">
              <p className="text-muted">Turn some on in Settings → Finance reviews.</p>
            </SlideFrame>
          ) : slideId ? (
            <Slide
              key={`${slideId}:${start}`}
              id={slideId}
              review={review}
              label={label}
              prevWord={prevWord}
              compare={prefs.compare}
              bills={extras?.bills ?? []}
              goals={extras?.goals ?? []}
              buckets={extras?.buckets ?? []}
              insights={insights ?? null}
            />
          ) : null}
        </div>
      </div>

      {/* Bottom bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "12px 20px",
          borderTop: "1px solid var(--color-divider)",
        }}
      >
        <Button variant="secondary" icon="arrowLeft" disabled={safeIndex === 0} onClick={() => go(-1)}>
          Back
        </Button>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }} aria-label={`Slide ${safeIndex + 1} of ${count}`}>
          {slides.map((id, i) => (
            <button
              key={id}
              aria-label={`Go to slide ${i + 1}`}
              aria-current={i === safeIndex}
              onClick={() => setIndex(i)}
              style={{
                width: i === safeIndex ? 22 : 8,
                height: 8,
                padding: 0,
                border: 0,
                borderRadius: 99,
                cursor: "pointer",
                background: i === safeIndex ? "var(--color-accent)" : "var(--color-divider)",
                transition: "width .2s",
              }}
            />
          ))}
        </div>
        <Button variant="primary" iconEnd="arrowRight" disabled={safeIndex >= count - 1} onClick={() => go(1)}>
          Next
        </Button>
      </div>
    </div>,
    document.body,
  );
}

// ── Slides ──────────────────────────────────────────────────────────────

interface SlideProps {
  id: ReviewSlideId;
  review: PeriodReview;
  label: string;
  prevWord: string;
  compare: boolean;
  bills: Bill[];
  goals: Goal[];
  buckets: BucketAccount[];
  insights: ReviewInsights | null;
}

function Slide(props: SlideProps) {
  const { id, review, label } = props;
  switch (id) {
    case "overview":
      return <OverviewSlide {...props} />;
    case "categories":
      return <CategoriesSlide {...props} />;
    case "daily":
      return (
        <SlideFrame kicker={label} title="Day by day">
          <DailyBars review={review} />
        </SlideFrame>
      );
    case "merchants":
      return (
        <SlideFrame kicker={label} title="Top merchants">
          {review.topMerchants.length === 0 ? (
            <Empty>No spending this {review.period}.</Empty>
          ) : (
            <RankList
              rows={review.topMerchants.map((m) => ({
                key: m.name,
                name: m.name,
                meta: `${m.count} ${m.count === 1 ? "charge" : "charges"}`,
                cents: m.spentCents,
              }))}
              total={review.spendingCents}
            />
          )}
        </SlideFrame>
      );
    case "largest":
      return (
        <SlideFrame kicker={label} title="Largest purchases">
          {review.largestPurchases.length === 0 ? (
            <Empty>No purchases this {review.period}.</Empty>
          ) : (
            <RankList
              rows={review.largestPurchases.map((t) => ({
                key: t.id,
                name: t.merchantName,
                meta: `${shortDate(t.postedAt)} · ${t.categoryName}`,
                cents: -t.amountCents,
                color: t.color,
              }))}
              total={review.spendingCents}
            />
          )}
        </SlideFrame>
      );
    case "budgets":
      return <BudgetsSlide {...props} />;
    case "bills":
      return <BillsSlide {...props} />;
    case "goals":
      return <GoalsSlide {...props} />;
    case "months":
      return <MonthsSlide {...props} />;
    case "movers":
      return <MoversSlide {...props} />;
    case "oneoffs":
      return <OneOffsSlide {...props} />;
    case "unusual":
      return <UnusualSlide {...props} />;
    case "guiltfree":
      return <GuiltFreeSlide {...props} />;
    case "networth":
      return <NetWorthSlide {...props} />;
    case "giving":
      return <GivingSlide {...props} />;
    case "ai":
      return <AiSlide {...props} />;
  }
}

function OverviewSlide({ review, label, prevWord, compare }: SlideProps) {
  const p = review.previous;
  const title = { week: "Your week in money", month: "Your month in money", year: "Your year in money" }[review.period];
  return (
    <SlideFrame kicker={label} title={title}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>
        <BigStat label="Income" cents={review.incomeCents} prev={compare ? p.incomeCents : null} prevWord={prevWord} goodWhenUp />
        <BigStat label="Spending" cents={review.spendingCents} prev={compare ? p.spendingCents : null} prevWord={prevWord} />
        <BigStat label="Saved" cents={review.savedCents} prev={compare ? p.savedCents : null} prevWord={prevWord} goodWhenUp signed />
      </div>
      <p style={{ marginTop: 22, fontSize: "var(--text-base)", color: "var(--content-secondary)", lineHeight: 1.6 }}>
        {headline(review, compare ? p : null, prevWord)}
      </p>
    </SlideFrame>
  );
}

function headline(review: PeriodReview, prev: ReviewTotals | null, prevWord: string): string {
  const parts: string[] = [];
  if (review.savingsRate != null) parts.push(`You kept ${Math.round(review.savingsRate * 100)}% of what came in.`);
  else if (review.incomeCents === 0 && review.spendingCents > 0) parts.push("No income recorded in this period yet.");
  if (prev && prev.spendingCents > 0) {
    const diff = review.spendingCents - prev.spendingCents;
    if (Math.abs(diff) >= 100)
      parts.push(`Spending was ${formatCentsWhole(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than ${prevWord}.`);
  }
  if (review.average && review.average.spendingCents > 0 && !review.pace) {
    const pct = Math.round(((review.spendingCents - review.average.spendingCents) / review.average.spendingCents) * 100);
    const span = review.period === "week" ? "3-week" : "3-month";
    if (Math.abs(pct) >= 3) parts.push(`That's ${Math.abs(pct)}% ${pct > 0 ? "above" : "below"} your ${span} average.`);
    else parts.push(`Right in line with your ${span} average.`);
  }
  if (review.pace) {
    const { projectedSpendingCents: projected, budgetCents: budget, elapsedDays, totalDays } = review.pace;
    let line = `Day ${elapsedDays} of ${totalDays}: on pace to spend ${formatCentsWhole(projected)}`;
    if (budget > 0) {
      const gap = budget - projected;
      line += gap >= 0 ? `, ${formatCentsWhole(gap)} under budget` : `, ${formatCentsWhole(-gap)} over budget`;
    }
    parts.push(`${line}.`);
  }
  const oneOff = review.oneOffs.reduce((s, o) => s + o.spentCents, 0);
  if (oneOff > 0) parts.push(`Without one-time events, everyday spending was ${formatCentsWhole(review.spendingCents - oneOff)}.`);
  parts.push(`${review.transactionCount} ${review.transactionCount === 1 ? "transaction" : "transactions"}.`);
  return parts.join(" ");
}

/** Yearly: income vs spending for each month, with the savings rate under it. */
function MonthsSlide({ review, label }: SlideProps) {
  const [hover, setHover] = useState<number | null>(null);
  const months = review.months;
  const max = Math.max(1, ...months.flatMap((m) => [m.incomeCents, m.spendingCents]));
  const shown = hover != null ? months[hover] : null;
  const monthName = (m: string) =>
    utc(`${m}-01`).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
  return (
    <SlideFrame kicker={label} title="Month by month">
      <div style={{ display: "flex", gap: 24, marginBottom: 14, flexWrap: "wrap" }}>
        <Legend color="var(--color-positive)" text="Income" />
        <Legend color="var(--color-accent)" text="Spending" />
        <MiniStat
          label={shown ? monthName(shown.month) : "hover a month"}
          value={
            shown
              ? `${formatCentsWhole(shown.incomeCents)} in · ${formatCentsWhole(shown.spendingCents)} out`
              : review.savingsRate != null
                ? `${Math.round(review.savingsRate * 100)}% saved this year`
                : "—"
          }
        />
      </div>
      <div
        role="img"
        aria-label={`Income and spending per month, ${label}`}
        style={{ display: "flex", alignItems: "flex-end", gap: "clamp(3px, 1vw, 12px)", height: "clamp(160px, 34vh, 320px)", borderBottom: "1px solid var(--color-divider)" }}
      >
        {months.map((m, i) => (
          <div
            key={m.month}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            title={`${monthName(m.month)}: ${formatCentsWhole(m.incomeCents)} in, ${formatCentsWhole(m.spendingCents)} out`}
            style={{ flex: 1, height: "100%", display: "flex", alignItems: "flex-end", gap: 2, opacity: hover == null || hover === i ? 1 : 0.5 }}
          >
            {[
              { v: m.incomeCents, c: "var(--color-positive)" },
              { v: m.spendingCents, c: "var(--color-accent)" },
            ].map((b, k) => (
              <div key={k} style={{ flex: 1, height: `${Math.max(b.v > 0 ? 1.5 : 0, (b.v / max) * 100)}%`, background: b.c, borderRadius: "3px 3px 0 0" }} />
            ))}
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: "clamp(3px, 1vw, 12px)", marginTop: 6 }}>
        {months.map((m) => (
          <div key={m.month} style={{ flex: 1, textAlign: "center", fontSize: "var(--text-2xs)", color: "var(--content-tertiary)", minWidth: 0 }}>
            <div>{monthName(m.month).slice(0, 3)}</div>
            <div style={{ fontWeight: 600, color: m.netCents < 0 ? "var(--color-negative)" : "var(--content-secondary)" }}>
              {m.savingsRate != null ? `${Math.round(m.savingsRate * 100)}%` : "–"}
            </div>
          </div>
        ))}
      </div>
      <p style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>Percent under each month: share of income kept.</p>
    </SlideFrame>
  );
}

function CategoriesSlide({ review, label, compare, prevWord }: SlideProps) {
  const top = review.categories.slice(0, 7);
  return (
    <SlideFrame kicker={label} title="Spending by category">
      {top.length === 0 ? (
        <Empty>No spending this {review.period}.</Empty>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 28, alignItems: "center" }}>
          <PieChart
            data={top.map((c) => ({ label: c.name, value: c.spentCents, color: c.color }))}
            format={formatCentsWhole}
            centerLabel="spent"
            ariaLabel={`${label} spending by category`}
          />
          <div style={{ display: "flex", flexDirection: "column" }}>
            {top.map((c) => (
              <div
                key={c.categoryId ?? c.name}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 2px",
                  borderTop: "1px solid color-mix(in srgb, var(--color-text) 7%, transparent)",
                }}
              >
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "var(--radius-sm)", background: c.color, flex: "none" }} />
                <span style={{ flex: 1, minWidth: 0 }}>{c.name}</span>
                {compare && <Delta now={c.spentCents} prev={c.previousSpentCents} prevWord={prevWord} compact />}
                <span style={{ fontWeight: 600, minWidth: 80, textAlign: "right" }}>{formatCentsWhole(c.spentCents)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </SlideFrame>
  );
}

/** Single-series bar chart: one bar per day, hover for the figure. */
function DailyBars({ review }: { review: PeriodReview }) {
  const [hover, setHover] = useState<number | null>(null);
  const days = review.dailySpending;
  const max = Math.max(1, ...days.map((d) => d.spentCents));
  const week = review.period === "week";
  const avg = Math.round(review.spendingCents / Math.max(1, days.length));
  const shown = hover != null ? days[hover] : null;
  return (
    <div>
      <div style={{ display: "flex", gap: 24, marginBottom: 14, flexWrap: "wrap" }}>
        <MiniStat label="daily average" value={formatCentsWhole(avg)} />
        <MiniStat label="busiest day" value={busiest(days)} />
        <MiniStat
          label={shown ? longDate(shown.date) : "hover a bar"}
          value={shown ? formatCentsWhole(shown.spentCents) : "—"}
        />
      </div>
      <div
        role="img"
        aria-label={`Spending per day, ${review.start} to ${review.end}`}
        style={{
          display: "flex",
          alignItems: "flex-end",
          gap: week ? 10 : 2,
          height: "clamp(180px, 38vh, 340px)",
          borderBottom: "1px solid var(--color-divider)",
        }}
      >
        {days.map((d, i) => (
          <div
            key={d.date}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            title={`${longDate(d.date)}: ${formatCentsWhole(d.spentCents)}`}
            style={{ flex: 1, height: "100%", display: "flex", alignItems: "flex-end", cursor: "default" }}
          >
            <div
              style={{
                width: "100%",
                height: `${Math.max(d.spentCents > 0 ? 1.5 : 0, (d.spentCents / max) * 100)}%`,
                background: "var(--color-accent)",
                opacity: hover == null || hover === i ? 1 : 0.45,
                borderRadius: "4px 4px 0 0",
                transition: "opacity .12s",
              }}
            />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: week ? 10 : 2, marginTop: 6 }}>
        {days.map((d, i) => (
          <div
            key={d.date}
            style={{ flex: 1, textAlign: "center", fontSize: "var(--text-2xs)", color: "var(--content-tertiary)" }}
          >
            {week ? weekday(d.date) : i === 0 || (i + 1) % 5 === 0 ? Number(d.date.slice(8)) : ""}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Each spending group against its budgets, with what went over. */
function BudgetsSlide({ review, label, prevWord, compare }: SlideProps) {
  const budgeted = review.groups.reduce((s, g) => s + g.budgetCents, 0);
  const spentInBudgeted = review.groups.filter((g) => g.budgetCents > 0).reduce((s, g) => s + g.spentCents, 0);
  const avgWord = review.period === "week" ? "3-week avg" : "3-month avg";
  return (
    <SlideFrame kicker={label} title="Budget vs actual">
      {budgeted > 0 && (
        <p style={{ marginTop: 0, color: "var(--content-secondary)" }}>
          {formatCentsWhole(spentInBudgeted)} spent of {formatCentsWhole(budgeted)} budgeted
          {review.period === "week" ? " (monthly budgets shared out by day)" : ""}
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "16px 32px", alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {review.groups.map((g) => {
            const pct = g.budgetCents > 0 ? g.spentCents / g.budgetCents : 0;
            const over = g.budgetCents > 0 && g.spentCents > g.budgetCents;
            return (
              <details key={g.categoryId ?? "none"}>
                <summary style={{ cursor: g.children.length ? "pointer" : "default", listStyle: "none" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                    <span style={{ fontWeight: 600, minWidth: 0 }}>
                      <span aria-hidden="true" style={{ display: "inline-block", width: 9, height: 9, borderRadius: "var(--radius-sm)", background: g.color, marginRight: 7 }} />
                      {g.name}
                    </span>
                    <span style={{ fontWeight: 600, whiteSpace: "nowrap", color: over ? "var(--color-negative)" : undefined }}>
                      {formatCentsWhole(g.spentCents)}
                      {g.budgetCents > 0 ? ` / ${formatCentsWhole(g.budgetCents)}` : ""}
                    </span>
                  </div>
                  {g.budgetCents > 0 && <Bar pct={pct} color={over ? "var(--color-negative)" : g.color} />}
                  {compare && (
                    <div style={{ display: "flex", gap: 12, marginTop: 4, flexWrap: "wrap" }}>
                      <Delta now={g.spentCents} prev={g.previousSpentCents} prevWord={prevWord} />
                      {g.averageCents != null && <Delta now={g.spentCents} prev={g.averageCents} prevWord={avgWord} />}
                    </div>
                  )}
                </summary>
                <div style={{ padding: "6px 0 0 16px", display: "flex", flexDirection: "column", gap: 4 }}>
                  {g.children.map((c) => (
                    <div key={c.categoryId} style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--text-sm)", color: "var(--content-secondary)" }}>
                      <span>{c.name}</span>
                      <span style={{ color: c.budgetCents > 0 && c.spentCents > c.budgetCents ? "var(--color-negative)" : undefined }}>
                        {formatCentsWhole(c.spentCents)}
                        {c.budgetCents > 0 ? ` / ${formatCentsWhole(c.budgetCents)}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            );
          })}
        </div>
        <div style={statCard}>
          <div style={{ fontWeight: 600, marginBottom: 10 }}>
            {review.overBudget.length === 0 ? "Nothing went over budget 🎉" : `Over budget (${review.overBudget.length})`}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {review.overBudget.slice(0, 8).map((o) => (
              <div key={o.categoryId} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ minWidth: 0 }}>{o.name}</span>
                <span style={{ whiteSpace: "nowrap" }}>
                  <strong style={{ color: "var(--color-negative)" }}>+{formatCentsWhole(o.overCents)}</strong>
                  <span style={{ color: "var(--content-tertiary)", fontSize: "var(--text-xs)" }}> of {formatCentsWhole(o.budgetCents)}</span>
                </span>
              </div>
            ))}
          </div>
          {review.pace && review.pace.budgetCents > 0 && (
            <p style={{ margin: "12px 0 0", fontSize: "var(--text-sm)", color: "var(--content-secondary)" }}>
              On pace for {formatCentsWhole(review.pace.projectedSpendingCents)} against {formatCentsWhole(review.pace.budgetCents)} budgeted.
            </p>
          )}
        </div>
      </div>
    </SlideFrame>
  );
}

/** Categories with the biggest change vs the period before, either way. */
function movers(review: PeriodReview) {
  // With nothing before to compare to (the first period of data), every category is a "change".
  if (review.previous.spendingCents === 0) return [];
  return review.categories
    .map((c) => ({ ...c, diff: c.spentCents - c.previousSpentCents }))
    .filter((c) => Math.abs(c.diff) >= 1_000)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, review.period === "year" ? 10 : 6);
}

function MoversSlide({ review, label, prevWord }: SlideProps) {
  const rows = movers(review);
  return (
    <SlideFrame kicker={label} title={`Biggest changes vs ${prevWord}`}>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {rows.map((c) => (
          <div
            key={c.categoryId ?? c.name}
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 2px", borderTop: "1px solid color-mix(in srgb, var(--color-text) 7%, transparent)" }}
          >
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "var(--radius-sm)", background: c.color, flex: "none" }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              {c.name}
              <span style={{ display: "block", fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
                {formatCentsWhole(c.previousSpentCents)} → {formatCentsWhole(c.spentCents)}
              </span>
            </span>
            <span style={{ fontWeight: 600, whiteSpace: "nowrap", color: c.diff > 0 ? "var(--color-negative)" : "var(--color-positive)" }}>
              {c.diff > 0 ? "▲ +" : "▼ −"}
              {formatCentsWhole(Math.abs(c.diff))}
            </span>
          </div>
        ))}
      </div>
    </SlideFrame>
  );
}

function OneOffsSlide({ review, label }: SlideProps) {
  const oneOff = review.oneOffs.reduce((s, o) => s + o.spentCents, 0);
  return (
    <SlideFrame kicker={label} title="One-time events">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16, marginBottom: 22 }}>
        <BigStat label="Everyday spending" cents={review.spendingCents - oneOff} prev={null} prevWord="" />
        <BigStat label="One-time events" cents={oneOff} prev={null} prevWord="" />
      </div>
      <RankList
        rows={review.oneOffs.map((o) => ({ key: o.categoryId ?? o.name, name: o.name, meta: "kept apart from everyday", cents: o.spentCents, color: o.color }))}
        total={review.spendingCents}
      />
    </SlideFrame>
  );
}

function UnusualSlide({ review, label }: SlideProps) {
  return (
    <SlideFrame kicker={label} title="Worth a look">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "16px 32px", alignItems: "start" }}>
        <div>
          <div style={{ fontWeight: 600, marginBottom: 10 }}>Unusual charges</div>
          {review.unusual.length === 0 ? (
            <Empty>Nothing out of the ordinary.</Empty>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {review.unusual.map((t) => (
                <div key={t.id} style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.merchantName}</div>
                    <div style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
                      {shortDate(t.postedAt)} · {t.reason}
                    </div>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: "var(--text-lg)", whiteSpace: "nowrap" }}>{formatCentsWhole(-t.amountCents)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div style={statCard}>
          <div style={{ fontWeight: 600, marginBottom: 10 }}>To sort out</div>
          {review.cleanup.length === 0 ? (
            <Empty>Everything has a category. 🎉</Empty>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {review.cleanup.map((c) => (
                <div key={c.categoryId ?? "none"} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span>
                    {c.name}
                    <span style={{ display: "block", fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
                      {c.count} {c.count === 1 ? "transaction" : "transactions"}
                    </span>
                  </span>
                  <strong>{formatCentsWhole(c.spentCents)}</strong>
                </div>
              ))}
              <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
                Give these a real category on the Transactions page so budgets see them.
              </p>
            </div>
          )}
        </div>
      </div>
    </SlideFrame>
  );
}

function GuiltFreeSlide({ review, label }: SlideProps) {
  return (
    <SlideFrame kicker={label} title="Guilt-free money">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 16 }}>
        {review.guiltFree.map((p) => {
          const pct = p.budgetCents > 0 ? p.spentCents / p.budgetCents : 0;
          const over = p.budgetCents > 0 && p.spentCents > p.budgetCents;
          return (
            <div key={p.userId} style={statCard}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", background: p.avatarColor ?? "var(--color-accent)" }} />
                {p.displayName}
              </div>
              <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: "clamp(1.6rem, 3.4vw, 2.3rem)", margin: "6px 0" }}>
                {formatCentsWhole(p.spentCents)}
              </div>
              {p.budgetCents > 0 && <Bar pct={pct} color={over ? "var(--color-negative)" : "var(--color-accent)"} />}
              <div style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)", marginTop: 6 }}>
                {p.budgetCents > 0
                  ? over
                    ? `${formatCentsWhole(p.spentCents - p.budgetCents)} over ${formatCentsWhole(p.budgetCents)}`
                    : `${formatCentsWhole(p.budgetCents - p.spentCents)} left of ${formatCentsWhole(p.budgetCents)}`
                  : "No weekly amount set for this period"}
                {` · ${p.count} ${p.count === 1 ? "purchase" : "purchases"}`}
              </div>
            </div>
          );
        })}
      </div>
    </SlideFrame>
  );
}

function NetWorthSlide({ review, label, prevWord }: SlideProps) {
  const { startCents, endCents, byMonth } = review.netWorth;
  const accounts = [...review.accounts].sort((a, b) => Math.abs(b.endCents - b.startCents) - Math.abs(a.endCents - a.startCents));
  return (
    <SlideFrame kicker={label} title="Net worth">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "16px 32px", alignItems: "start" }}>
        <div>
          <BigStat label={`Net worth, end of ${review.period}`} cents={endCents} prev={startCents} prevWord={`start of ${review.period}`} goodWhenUp signed />
          {byMonth.length >= 2 && (
            <div style={{ marginTop: 14 }}>
              <TrendChart history={byMonth} color="var(--color-accent)" height={110} />
            </div>
          )}
          <p style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
            Rebuilt from today's balances and the transactions since, so manual balance edits can shift it.
          </p>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          {accounts.map((a) => {
            const diff = a.endCents - a.startCents;
            return (
              <div
                key={a.id}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 2px", borderTop: "1px solid color-mix(in srgb, var(--color-text) 7%, transparent)" }}
              >
                <span style={{ flex: 1, minWidth: 0 }}>
                  {a.name}
                  <span style={{ display: "block", fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>
                    {formatCentsWhole(a.startCents)} → {formatCentsWhole(a.endCents)}
                  </span>
                </span>
                <span
                  title={`change vs ${prevWord === "last year" ? "the start of the year" : "the start"}`}
                  style={{ fontWeight: 600, whiteSpace: "nowrap", color: diff === 0 ? "var(--content-tertiary)" : diff > 0 ? "var(--color-positive)" : "var(--color-negative)" }}
                >
                  {diff === 0 ? "–" : `${diff > 0 ? "+" : "−"}${formatCentsWhole(Math.abs(diff))}`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </SlideFrame>
  );
}

function GivingSlide({ review, label }: SlideProps) {
  const subs = review.subscriptions;
  return (
    <SlideFrame kicker={label} title={!subs ? "Giving" : review.givingCents > 0 ? "Giving and recurring charges" : "Recurring charges"}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "16px 32px", alignItems: "start" }}>
        {review.givingCents > 0 && <BigStat label={`Given this ${review.period}`} cents={review.givingCents} prev={null} prevWord="" />}
        {subs && subs.yearlyCents > 0 && (
          <div>
            <BigStat label="Recurring charges found, per year (as of today)" cents={subs.yearlyCents} prev={null} prevWord="" />
            <div style={{ marginTop: 12 }}>
              <RankList rows={subs.top.map((t) => ({ key: t.name, name: t.name, meta: `${formatCentsWhole(Math.round(t.yearlyCents / 12))} a month`, cents: t.yearlyCents }))} />
            </div>
          </div>
        )}
      </div>
    </SlideFrame>
  );
}

function AiSlide({ review, label, insights }: SlideProps) {
  if (!insights) return null;
  const year = review.period === "year";
  const columns = year
    ? [
        { title: "Wins", items: insights.wins },
        { title: "Concerns", items: insights.concerns },
        { title: "Goals for next year", items: insights.suggestions },
      ]
    : [
        { title: "To talk about", items: [...insights.concerns, ...insights.suggestions] },
        { title: "Going well", items: insights.wins },
      ];
  return (
    <SlideFrame kicker={`${label} · AI`} title={year ? "The year in review" : "What to talk about"}>
      {insights.summary && (
        <p style={{ marginTop: 0, fontSize: "clamp(1.05rem, 2vw, 1.3rem)", lineHeight: 1.6, maxWidth: 820 }}>{insights.summary}</p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "16px 28px" }}>
        {columns
          .filter((c) => c.items.length > 0)
          .map((c) => (
            <div key={c.title} style={statCard}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{c.title}</div>
              <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6, lineHeight: 1.5 }}>
                {c.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
      </div>
    </SlideFrame>
  );
}

function BillsSlide({ bills, review }: SlideProps) {
  const horizon = review.period === "week" ? 7 : 31;
  const upcoming = bills
    .filter((b) => b.daysUntilDue >= 0 && b.daysUntilDue <= horizon)
    .sort((a, b) => a.daysUntilDue - b.daysUntilDue);
  const total = upcoming.reduce((s, b) => s + b.amountCents, 0);
  return (
    <SlideFrame kicker={`Next ${review.period === "week" ? "7" : "31"} days`} title="Due before the next review">
      {upcoming.length === 0 ? (
        <Empty>Nothing due in the next {review.period}. 🎉</Empty>
      ) : (
        <>
          <p style={{ marginTop: 0, color: "var(--content-secondary)" }}>
            {upcoming.length} {upcoming.length === 1 ? "bill" : "bills"} · {formatCentsWhole(total)} due
          </p>
          <RankList
            rows={upcoming.map((b) => ({
              key: b.id,
              name: b.name,
              meta: `${b.daysUntilDue === 0 ? "due today" : `in ${b.daysUntilDue} ${b.daysUntilDue === 1 ? "day" : "days"}`} · ${shortDate(b.nextDueDate)}${b.autopay ? " · autopay" : ""}`,
              cents: b.amountCents,
              color: b.color,
            }))}
          />
        </>
      )}
    </SlideFrame>
  );
}

function GoalsSlide({ goals, buckets, label }: SlideProps) {
  return (
    <SlideFrame kicker={`${label} · as of today`} title="Goals and buckets">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "18px 28px" }}>
        {goals.map((g) => {
          const pct = g.targetCents > 0 ? g.savedCents / g.targetCents : 0;
          const target = g.targetDate?.slice(0, 7) ?? null;
          const status =
            pct >= 1
              ? "Reached 🎉"
              : !target || !g.projectedCompletion
                ? null
                : g.projectedCompletion <= target
                  ? "On track"
                  : "Behind";
          return (
            <div key={g.id}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ fontWeight: 600 }}>{g.name}</span>
                {status && (
                  <span style={{ color: status === "Behind" ? "var(--color-negative)" : "var(--color-positive)", fontWeight: 600 }}>
                    {status}
                  </span>
                )}
              </div>
              <Bar pct={pct} color={g.color} />
              <div style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)", marginTop: 4 }}>
                {formatCentsWhole(g.savedCents)} of {formatCentsWhole(g.targetCents)} ({Math.min(100, Math.round(pct * 100))}%)
                {g.projectedCompletion ? ` · projected ${g.projectedCompletion}` : ""}
              </div>
            </div>
          );
        })}
      </div>
      {buckets.map((a) => (
        <div key={a.accountId} style={{ marginTop: 26 }}>
          <div style={{ fontWeight: 600, marginBottom: 10 }}>
            {a.accountName} buckets
            <span style={{ fontWeight: 400, color: "var(--content-tertiary)", fontSize: "var(--text-sm)" }}>
              {" "}· {formatCentsWhole(a.balanceCents)}, {formatCentsWhole(a.unassignedCents)} unassigned
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: "12px 24px" }}>
            {a.buckets.map((b) => (
              <div key={b.id}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--text-sm)", marginBottom: 3 }}>
                  <span>{b.name}</span>
                  <span style={{ fontWeight: 600 }}>
                    {formatCentsWhole(b.allocatedCents)}
                    {b.targetCents ? ` / ${formatCentsWhole(b.targetCents)}` : ""}
                  </span>
                </div>
                {b.targetCents ? <Bar pct={b.allocatedCents / b.targetCents} color={b.color} thin /> : null}
              </div>
            ))}
          </div>
        </div>
      ))}
    </SlideFrame>
  );
}

// ── Building blocks ─────────────────────────────────────────────────────

function SlideFrame({ kicker, title, children }: { kicker: string; title: string; children: ReactNode }) {
  return (
    <section style={{ animation: "fadeIn .25s ease" }}>
      <div
        style={{
          fontSize: "var(--text-xs)",
          letterSpacing: ".06em",
          textTransform: "uppercase",
          color: "var(--content-tertiary)",
          fontWeight: 600,
        }}
      >
        {kicker}
      </div>
      <h2
        style={{
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          fontSize: "clamp(1.6rem, 3.6vw, 2.6rem)",
          margin: "6px 0 24px",
          lineHeight: 1.15,
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

const statCard: CSSProperties = {
  background: "var(--color-surface)",
  border: "1px solid var(--color-divider)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--shadow-sm)",
  padding: "18px 20px",
};

function BigStat({
  label,
  cents,
  prev,
  prevWord,
  goodWhenUp = false,
  signed = false,
}: {
  label: string;
  cents: number;
  prev: number | null;
  prevWord: string;
  goodWhenUp?: boolean;
  signed?: boolean;
}) {
  return (
    <div style={statCard}>
      <div style={{ fontSize: "var(--text-sm)", color: "var(--content-tertiary)" }}>{label}</div>
      <div
        style={{
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          fontSize: "clamp(1.8rem, 4vw, 2.8rem)",
          lineHeight: 1.15,
          margin: "4px 0 6px",
          color: signed ? (cents >= 0 ? "var(--color-positive)" : "var(--color-negative)") : undefined,
        }}
      >
        {formatCentsWhole(cents)}
      </div>
      {prev != null && <Delta now={cents} prev={prev} prevWord={prevWord} goodWhenUp={goodWhenUp} />}
    </div>
  );
}

/** "▲ 12% vs last month" — coloured by whether the change is good, with the arrow so it's never colour alone. */
function Delta({
  now,
  prev,
  prevWord,
  goodWhenUp = false,
  compact = false,
}: {
  now: number;
  prev: number;
  prevWord: string;
  goodWhenUp?: boolean;
  compact?: boolean;
}) {
  const diff = now - prev;
  let text: string;
  // Nothing to compare with (e.g. the first year of data): say nothing rather than "▲ $X".
  if (prev === 0 && !compact) return null;
  if (prev === 0 && now === 0) text = "–";
  else if (prev === 0 || Math.abs(prev) < 100) text = compact ? "new" : `${formatCentsWhole(diff)} vs ${prevWord}`;
  else {
    const pct = Math.round((diff / Math.abs(prev)) * 100);
    text = pct === 0 ? `same as ${prevWord}` : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%${compact ? "" : ` vs ${prevWord}`}`;
  }
  const good = diff === 0 ? null : diff > 0 === goodWhenUp;
  return (
    <span
      title={`${prevWord}: ${formatCentsWhole(prev)}`}
      style={{
        fontSize: "var(--text-xs)",
        fontWeight: 600,
        color: good == null ? "var(--content-tertiary)" : good ? "var(--color-positive)" : "var(--color-negative)",
      }}
    >
      {text}
    </span>
  );
}

function RankList({
  rows,
  total,
}: {
  rows: { key: string; name: string; meta: string; cents: number; color?: string }[];
  total?: number;
}) {
  const max = Math.max(1, ...rows.map((r) => r.cents));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {rows.map((r, i) => (
        <div key={r.key} style={{ display: "grid", gridTemplateColumns: "28px 1fr auto", gap: "4px 12px", alignItems: "center" }}>
          <span style={{ color: "var(--content-tertiary)", fontWeight: 600 }}>{i + 1}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>{r.meta}</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontWeight: 600, fontSize: "var(--text-lg)" }}>{formatCentsWhole(r.cents)}</div>
            {total ? (
              <div style={{ fontSize: "var(--text-2xs)", color: "var(--content-tertiary)" }}>
                {Math.round((r.cents / total) * 100)}% of spending
              </div>
            ) : null}
          </div>
          <div style={{ gridColumn: "2 / 4" }}>
            <Bar pct={r.cents / max} color={r.color ?? "var(--color-accent)"} thin />
          </div>
        </div>
      ))}
    </div>
  );
}

function Bar({ pct, color, thin = false }: { pct: number; color: string; thin?: boolean }) {
  return (
    <div style={{ height: thin ? 4 : 7, borderRadius: 99, background: "var(--color-neutral-900)", overflow: "hidden" }}>
      <div style={{ height: "100%", width: `${Math.min(100, Math.max(0, pct * 100))}%`, background: color, borderRadius: 99 }} />
    </div>
  );
}

function Legend({ color, text }: { color: string; text: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--content-secondary)" }}>
      <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "var(--radius-sm)", background: color }} />
      {text}
    </span>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: "var(--text-xl)" }}>{value}</div>
      <div style={{ fontSize: "var(--text-xs)", color: "var(--content-tertiary)" }}>{label}</div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p style={{ color: "var(--content-tertiary)", fontSize: "var(--text-base)" }}>{children}</p>;
}

function busiest(days: PeriodReview["dailySpending"]): string {
  const top = days.reduce<PeriodReview["dailySpending"][number] | null>(
    (best, d) => (d.spentCents > (best?.spentCents ?? 0) ? d : best),
    null,
  );
  return top ? `${shortDate(top.date)} · ${formatCentsWhole(top.spentCents)}` : "—";
}

const utc = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00Z`);
const shortDate = (day: string) =>
  utc(day).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const longDate = (day: string) =>
  utc(day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const weekday = (day: string) => utc(day).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
