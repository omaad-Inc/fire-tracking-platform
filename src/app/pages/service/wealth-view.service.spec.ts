import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';

import { AssetsStateService } from './assets-state.service';
import { DashboardService, WealthHistoryPoint } from './dashboard.service';
import { WealthViewService, isoDay, sliceWealthSeries, wealthSeriesOf } from './wealth-view.service';

/**
 * The wealth headline is ONE computation shared by the home hero and the
 * Patrimoine page. These lock its rules: what a window contains, what the
 * variation is measured against, and when a percentage would be meaningless.
 */
const NOW = new Date(2026, 11, 29); // 29 Dec 2026, local
const day = (daysAgo: number) => isoDay(new Date(2026, 11, 29 - daysAgo));

describe('sliceWealthSeries', () => {
    const daily = Array.from({ length: 40 }, (_, i) => ({ date: day(39 - i), value: 1000 + i }));

    it('keeps the window, opening on the cutoff day itself', () => {
        const out = sliceWealthSeries(daily, 7, NOW);
        expect(out.length).toBe(8);
        expect(out[0].date).toBe(day(7));
        expect(out[out.length - 1].date).toBe(day(0));
    });

    it('returns everything for the whole history (0 days)', () => {
        expect(sliceWealthSeries(daily, 0, NOW).length).toBe(40);
    });

    it('opens a sparse window on the last point before it', () => {
        const sparse = [
            { date: day(60), value: 100 },
            { date: day(40), value: 200 },
            { date: day(10), value: 300 },
            { date: day(0), value: 400 },
        ];
        const out = sliceWealthSeries(sparse, 30, NOW);
        expect(out.map(p => p.value)).toEqual([200, 300, 400]);
    });
});

describe('wealthSeriesOf', () => {
    const rows: WealthHistoryPoint[] = [
        { date: day(3), assets: 900, net: 900, estimated: true },
        { date: day(2), assets: 1000, net: 400, estimated: false },
        { date: day(1), assets: 1100, net: 450, estimated: false },
    ];

    it('reads gross assets off every row', () => {
        expect(wealthSeriesOf(rows, 'gross', false).map(p => p.value)).toEqual([900, 1000, 1100]);
    });

    it('drops rebuilt points from net worth when two measured ones remain', () => {
        expect(wealthSeriesOf(rows, 'net', false).map(p => p.value)).toEqual([400, 450]);
    });

    it('keeps rebuilt points when they are all there is to draw', () => {
        expect(wealthSeriesOf(rows.slice(0, 2), 'net', false).map(p => p.value)).toEqual([900, 400]);
    });
});

describe('WealthViewService', () => {
    const summary = signal<{ total_assets: number; total_debts: number } | null>(null);
    const history = signal<WealthHistoryPoint[] | null>(null);
    const today = new Date();
    const ago = (n: number) => isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));

    function make(): WealthViewService {
        localStorage.removeItem('omaad_wealth_measure');
        localStorage.removeItem('omaad_wealth_range');
        const resource = { data: history, status: signal('success'), load: () => Promise.resolve(history() ?? []) };
        TestBed.configureTestingModule({
            providers: [
                WealthViewService,
                { provide: DashboardService, useValue: {
                    summaryData: summary, wealthHistory: () => resource, loadDashboard: () => Promise.resolve(),
                } },
                { provide: AssetsStateService, useValue: {
                    assetsUpdated$: new Subject(), debtsUpdated$: new Subject(),
                    savingsUpdated$: new Subject(), transactionsUpdated$: new Subject(),
                } },
            ],
        });
        return TestBed.inject(WealthViewService);
    }

    beforeEach(() => {
        summary.set({ total_assets: 27079.01, total_debts: 24472.84 });
        history.set([
            { date: ago(30), assets: 26000, net: 3613.28, estimated: false },
            { date: ago(10), assets: 26500, net: 3017.31, estimated: false },
            { date: ago(0), assets: 27079.01, net: 2606.17, estimated: false },
        ]);
    });

    it('defaults to net worth over one month, from the summary totals', () => {
        const svc = make();
        expect(svc.measure()).toBe('net');
        expect(svc.rangeKey()).toBe('m1');
        expect(svc.current()).toBeCloseTo(2606.17, 2);
        expect(svc.change()).toBeCloseTo(-1007.11, 2);
        expect(svc.changePercent()).toBeCloseTo(-27.87, 1);
    });

    it('switches every figure to gross assets and remembers the choice', () => {
        const svc = make();
        svc.setMeasure('gross');
        expect(svc.current()).toBeCloseTo(27079.01, 2);
        expect(svc.change()).toBeCloseTo(1079.01, 2);
        expect(localStorage.getItem('omaad_wealth_measure')).toBe('gross');
    });

    it('gives no variation on a single point, and no percentage from a zero opening', () => {
        const svc = make();
        history.set([{ date: ago(0), assets: 100, net: 100, estimated: false }]);
        expect(svc.change()).toBeNull();
        expect(svc.changePercent()).toBeNull();

        history.set([
            { date: ago(5), assets: 0, net: 0, estimated: false },
            { date: ago(0), assets: 100, net: 100, estimated: false },
        ]);
        expect(svc.change()).toBeCloseTo(2606.17, 2);
        expect(svc.changePercent()).toBeNull();
    });

    it('prints nothing before the totals load (never a fake zero)', () => {
        const svc = make();
        summary.set(null);
        expect(svc.current()).toBeNull();
        expect(svc.change()).toBeNull();
    });
});
