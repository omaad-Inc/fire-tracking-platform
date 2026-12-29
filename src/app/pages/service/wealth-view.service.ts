import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { merge } from 'rxjs';
import { AssetsStateService } from './assets-state.service';
import { DashboardService, WealthHistoryPoint } from './dashboard.service';

/**
 * The ONE wealth headline of the app: which measure is shown (net worth or
 * gross assets), over which period, and the figures that follow from them.
 *
 * Home and Patrimoine both read this service, so they cannot disagree: before
 * it, the home hero printed the server's net worth with a fixed 30-day change
 * while Patrimoine recomputed a net worth of its own from the asset and debt
 * lists (counting debts the server leaves out) next to a lifetime gain against
 * purchase price. Same label, two numbers, two meanings of "variation".
 *
 * Same model as the mobile app (lib/core/wealth/wealth_view.dart): the current
 * value comes from the dashboard summary, the variation is that value minus the
 * first point of the selected window, and the choice of measure and period is
 * remembered on the device.
 */

export type WealthMeasure = 'net' | 'gross';
export type WealthRangeKey = 'w1' | 'm1' | 'm3' | 'm6' | 'y1' | 'max';

export interface WealthRange {
    key: WealthRangeKey;
    /** Window in days; 0 = all history. */
    days: number;
}

export const WEALTH_MEASURES: readonly WealthMeasure[] = ['net', 'gross'];

export const WEALTH_RANGES: readonly WealthRange[] = [
    { key: 'w1', days: 7 },
    { key: 'm1', days: 30 },
    { key: 'm3', days: 91 },
    { key: 'm6', days: 182 },
    { key: 'y1', days: 365 },
    { key: 'max', days: 0 },
];

export interface WealthPoint {
    /** 'YYYY-MM-DD' */
    date: string;
    value: number;
}

const MEASURE_KEY = 'omaad_wealth_measure';
const RANGE_KEY = 'omaad_wealth_range';

/** Local calendar day as 'YYYY-MM-DD' (never toISOString: that is UTC). */
export function isoDay(d: Date): string {
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * The points of `all` that fall in the last `days` days (0 = everything).
 * Compares calendar days, not instants. When no point sits on the first day of
 * the window, the last point BEFORE it opens the series: the value the window
 * started from is what a variation must be measured against, and a sparse
 * history (one snapshot a week) would otherwise open on a later, wrong value.
 */
export function sliceWealthSeries(all: readonly WealthPoint[], days: number, now: Date = new Date()): WealthPoint[] {
    if (days <= 0 || all.length === 0) return [...all];
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    const cutoff = isoDay(start);
    const kept = all.filter(p => p.date >= cutoff);
    if (kept.length && kept[0].date === cutoff) return kept;
    let opener: WealthPoint | null = null;
    for (const p of all) {
        if (p.date < cutoff) opener = p; else break;
    }
    return opener ? [opener, ...kept] : kept;
}

/** The series of one measure out of the shared history rows. */
export function wealthSeriesOf(rows: readonly WealthHistoryPoint[], measure: WealthMeasure, wholeHistory: boolean): WealthPoint[] {
    if (measure === 'gross') return rows.map(r => ({ date: r.date, value: r.assets }));
    // Net worth: a rebuilt point knows the assets of that day but not its
    // debts, so it overstates. Leave them out whenever enough measured points
    // remain to draw a line (always on the whole history, where rebuilt months
    // would otherwise dominate the curve).
    const measured = rows.filter(r => !r.estimated);
    const source = wholeHistory || measured.length >= 2 ? measured : rows;
    return source.map(r => ({ date: r.date, value: r.net }));
}

@Injectable({ providedIn: 'root' })
export class WealthViewService {
    private dashboard = inject(DashboardService);
    private state = inject(AssetsStateService);

    readonly measure = signal<WealthMeasure>(this.read(MEASURE_KEY, WEALTH_MEASURES, 'net'));
    readonly rangeKey = signal<WealthRangeKey>(this.read(RANGE_KEY, WEALTH_RANGES.map(r => r.key), 'm1'));
    readonly range = computed<WealthRange>(() => WEALTH_RANGES.find(r => r.key === this.rangeKey()) ?? WEALTH_RANGES[1]);

    private readonly history = computed(() => this.dashboard.wealthHistory(this.rangeKey() === 'max' ? 'max' : 'year'));

    /** Summary totals, the same ones every other screen reads. Null before the first load. */
    readonly assets = computed<number | null>(() => this.dashboard.summaryData()?.total_assets ?? null);
    readonly debts = computed<number | null>(() => this.dashboard.summaryData()?.total_debts ?? null);
    readonly net = computed<number | null>(() => {
        const a = this.assets();
        return a === null ? null : a - (this.debts() ?? 0);
    });

    /** The headline figure for the selected measure. */
    readonly current = computed<number | null>(() => this.measure() === 'gross' ? this.assets() : this.net());

    /** The selected measure over the selected window, oldest first. */
    readonly series = computed<WealthPoint[]>(() => {
        const rows = this.history().data() ?? [];
        const whole = this.rangeKey() === 'max';
        return sliceWealthSeries(wealthSeriesOf(rows, this.measure(), whole), this.range().days);
    });

    /** True while there is nothing to draw yet; a cold failure is `seriesError`, not loading. */
    readonly seriesLoading = computed(() => this.history().data() === null && this.history().status() !== 'error');
    readonly seriesError = computed(() => this.history().data() === null && this.history().status() === 'error');

    /** Current value minus the value the window opened on. Null without two points. */
    readonly change = computed<number | null>(() => {
        const s = this.series();
        const now = this.current();
        if (now === null || s.length < 2) return null;
        return now - s[0].value;
    });

    /** That change as a share of the opening value. Null when it opened at zero or below. */
    readonly changePercent = computed<number | null>(() => {
        const s = this.series();
        const change = this.change();
        if (change === null || s[0].value <= 0) return null;
        return (change / s[0].value) * 100;
    });

    constructor() {
        // Load whichever history the selected period needs (a period change
        // inside the 12-month window reuses the same resource: no request).
        effect(() => { void this.history().load().catch(() => { /* surfaced as seriesError */ }); });

        // A write anywhere drops the dashboard caches (DashboardService does it,
        // and was constructed first, so the invalidation precedes this refetch).
        merge(
            this.state.assetsUpdated$,
            this.state.debtsUpdated$,
            this.state.savingsUpdated$,
            this.state.transactionsUpdated$,
        ).subscribe(() => this.refresh());
    }

    setMeasure(measure: WealthMeasure): void {
        this.measure.set(measure);
        this.write(MEASURE_KEY, measure);
    }

    setRange(key: WealthRangeKey): void {
        this.rangeKey.set(key);
        this.write(RANGE_KEY, key);
    }

    /** Refetch the totals and the history (after a write, or on retry). */
    refresh(): void {
        void this.dashboard.loadDashboard();
        void this.history().load().catch(() => { /* surfaced as seriesError */ });
    }

    private read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
        try {
            const v = localStorage.getItem(key) as T | null;
            return v && allowed.includes(v) ? v : fallback;
        } catch { return fallback; }
    }

    private write(key: string, value: string): void {
        try { localStorage.setItem(key, value); } catch { /* private mode: the choice lasts the session */ }
    }
}
