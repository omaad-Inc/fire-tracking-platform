import { ChangeDetectionStrategy, Component, HostListener, OnInit, computed, inject, input, signal } from '@angular/core';
import { NgClass } from '@angular/common';
import { RouterLink } from '@angular/router';
import { I18nService } from '../../../i18n/i18n.service';
import { AppAmountComponent } from '../../../core/components/app-amount.component';
import { DashboardService } from '../../service/dashboard.service';
import {
    WEALTH_MEASURES, WEALTH_RANGES, WealthMeasure, WealthPoint, WealthRangeKey, WealthViewService,
} from '../../service/wealth-view.service';

/** 'YYYY-MM-DD' → "20 déc. 2026" / "Dec 20, 2026", built from the parts (no UTC shift). */
export function formatWealthDate(iso: string, lang: string): string {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    return new Date(y, m - 1, d).toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * The wealth headline shared by the home hero and the Patrimoine page: the
 * measure (a menu: net worth or gross assets), the amount, and its variation
 * over the selected period. Both screens render THIS component over
 * WealthViewService, so the number, the period and the meaning of the
 * variation are the same everywhere, and changing one changes the other.
 *
 * `condensed` is the home variant: the period becomes a menu (the full page
 * has the row of period pills under its chart), a sparkline sits at the right,
 * and the amount links to Patrimoine through `openLink`.
 *
 * `scrub` is the point picked on the Patrimoine chart: while set, the headline
 * shows that day's value and date instead of today's figure and variation.
 */
@Component({
    selector: 'app-wealth-headline',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [NgClass, RouterLink, AppAmountComponent],
    host: { class: 'block min-w-0' },
    template: `
        @if (shown() === null) {
            <!-- Totals not loaded yet: hold the space, never print a fake zero. -->
            <div class="animate-pulse" aria-hidden="true" data-testid="wealth-headline-skeleton">
                <div class="h-4 w-28 rounded bg-surface-200 dark:bg-surface-800"></div>
                <div class="h-10 w-56 max-w-full rounded bg-surface-200 dark:bg-surface-800 mt-3"></div>
                <div class="h-5 w-44 rounded bg-surface-200 dark:bg-surface-800 mt-3"></div>
            </div>
        } @else {
            <div class="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4" data-testid="wealth-headline">
                <div class="min-w-0">
                    <!-- Measure: a menu, not a label -->
                    <div class="flex items-center gap-2 flex-wrap">
                        <div class="relative">
                            <button type="button" (click)="toggle('measure')" data-testid="wealth-measure"
                                    class="omaad-press inline-flex items-center gap-1.5 -ml-1 px-1 py-0.5 rounded-md text-sm font-medium
                                           text-surface-500 dark:text-surface-400 hover:text-surface-900 dark:hover:text-surface-0 transition-colors"
                                    aria-haspopup="listbox" [attr.aria-expanded]="menu() === 'measure'">
                                {{ t('wealth.measure.' + wealth.measure() + '.label') }}
                                <i class="pi pi-chevron-down text-[10px] transition-transform" [ngClass]="menu() === 'measure' ? 'rotate-180' : ''" aria-hidden="true"></i>
                            </button>
                            @if (menu() === 'measure') {
                                <div class="fixed inset-0 z-40" (click)="close()" aria-hidden="true"></div>
                                <ul role="listbox" [attr.aria-label]="t('wealth.measure.choose')" data-testid="wealth-measure-menu"
                                    class="omaad-fade-in absolute left-0 top-full mt-2 z-50 w-72 max-w-[calc(100vw-3rem)] p-1.5 m-0 list-none rounded-xl
                                           bg-surface-0 dark:bg-surface-800 border border-surface-200 dark:border-surface-700 shadow-lifted">
                                    @for (m of measures; track m) {
                                        <li role="option" [attr.aria-selected]="wealth.measure() === m">
                                            <button type="button" (click)="pickMeasure(m)" [attr.data-testid]="'wealth-measure-' + m"
                                                    class="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors
                                                           hover:bg-surface-100 dark:hover:bg-surface-700">
                                                <span class="min-w-0 flex-1">
                                                    <span class="block text-sm font-semibold text-surface-900 dark:text-surface-0">{{ t('wealth.measure.' + m + '.label') }}</span>
                                                    <span class="block text-xs text-surface-500 dark:text-surface-400 mt-0.5">{{ t('wealth.measure.' + m + '.desc') }}</span>
                                                </span>
                                                @if (wealth.measure() === m) {
                                                    <i class="pi pi-check text-sm text-brand-700 dark:text-ochre-400 shrink-0" aria-hidden="true"></i>
                                                }
                                            </button>
                                        </li>
                                    }
                                </ul>
                            }
                        </div>
                        <ng-content select="[labelExtra]"></ng-content>
                    </div>

                    <!-- The amount -->
                    <div class="mt-1 font-bold leading-none tracking-tight"
                         [ngClass]="[condensed() ? 'text-4xl md:text-5xl' : 'text-[2.5rem] md:text-5xl',
                                     shown()! < 0 ? 'text-negative' : 'text-surface-900 dark:text-surface-0']"
                         data-testid="wealth-amount">
                        @if (openLink(); as link) {
                            <a [routerLink]="link" class="omaad-press no-underline text-inherit rounded-md" [attr.aria-label]="t('wealth.open')" data-testid="wealth-open">
                                <app-amount [value]="abs(shown()!)" [prefix]="shown()! < 0 ? '−' : ''" [hero]="true" />
                            </a>
                        } @else {
                            <app-amount [value]="abs(shown()!)" [prefix]="shown()! < 0 ? '−' : ''" [hero]="true" [animate]="scrub() === null" />
                        }
                    </div>

                    <!-- Variation over the period (or the day under the pointer) -->
                    <div class="flex items-center flex-wrap gap-x-2 gap-y-1.5 mt-2.5 min-h-[1.75rem]" data-testid="wealth-variation">
                        @if (scrub(); as point) {
                            <span class="text-sm text-surface-500 dark:text-surface-400">{{ dateOf(point) }}</span>
                        } @else {
                            @if (wealth.change() !== null) {
                                <app-amount [value]="abs(wealth.change()!)" [prefix]="sign()" [animate]="false"
                                            class="text-sm font-semibold" [ngClass]="trendText()" />
                                @if (wealth.changePercent() !== null) {
                                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-sm font-semibold" [ngClass]="trendChip()">
                                        @if (trend() !== 0) {
                                            <i class="pi text-[9px]" [ngClass]="trend() > 0 ? 'pi-caret-up' : 'pi-caret-down'" aria-hidden="true"></i>
                                        }
                                        {{ percent() }}
                                    </span>
                                }
                            } @else if (wealth.seriesLoading()) {
                                <span class="h-5 w-32 rounded bg-surface-200 dark:bg-surface-800 animate-pulse" aria-hidden="true"></span>
                            }

                            @if (condensed()) {
                                <!-- Home: the period is chosen here -->
                                <div class="relative">
                                    <button type="button" (click)="toggle('range')" data-testid="wealth-period"
                                            class="omaad-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-sm font-medium whitespace-nowrap
                                                   bg-surface-100 dark:bg-surface-800 text-surface-700 dark:text-surface-200
                                                   hover:bg-surface-200 dark:hover:bg-surface-700 transition-colors"
                                            aria-haspopup="listbox" [attr.aria-expanded]="menu() === 'range'">
                                        {{ t('wealth.range.' + wealth.rangeKey() + '.long') }}
                                        <i class="pi pi-chevron-down text-[9px]" aria-hidden="true"></i>
                                    </button>
                                    @if (menu() === 'range') {
                                        <div class="fixed inset-0 z-40" (click)="close()" aria-hidden="true"></div>
                                        <ul role="listbox" [attr.aria-label]="t('wealth.range.choose')" data-testid="wealth-period-menu"
                                            class="omaad-fade-in absolute left-0 top-full mt-2 z-50 w-52 p-1.5 m-0 list-none rounded-xl
                                                   bg-surface-0 dark:bg-surface-800 border border-surface-200 dark:border-surface-700 shadow-lifted">
                                            @for (r of ranges; track r.key) {
                                                <li role="option" [attr.aria-selected]="wealth.rangeKey() === r.key">
                                                    <button type="button" (click)="pickRange(r.key)" [attr.data-testid]="'wealth-period-' + r.key"
                                                            class="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left text-sm transition-colors
                                                                   text-surface-900 dark:text-surface-0 hover:bg-surface-100 dark:hover:bg-surface-700">
                                                        {{ t('wealth.range.' + r.key + '.long') }}
                                                        @if (wealth.rangeKey() === r.key) {
                                                            <i class="pi pi-check text-sm text-brand-700 dark:text-ochre-400" aria-hidden="true"></i>
                                                        }
                                                    </button>
                                                </li>
                                            }
                                        </ul>
                                    }
                                </div>
                            } @else if (wealth.change() !== null) {
                                <span class="text-sm text-surface-500 dark:text-surface-400">{{ t('wealth.range.' + wealth.rangeKey() + '.caption') }}</span>
                            } @else if (!wealth.seriesLoading()) {
                                <span class="text-sm text-surface-500 dark:text-surface-400">{{ t('wealth.noHistory') }}</span>
                            }
                        }
                    </div>
                </div>

                <!-- Home only: the trajectory at a glance. Decorative: the chip
                     beside the amount carries the direction in an arrow and a figure. -->
                @if (condensed() && spark(); as sp) {
                    <svg class="w-full sm:w-44 md:w-60 h-14 sm:h-16 shrink-0" [attr.viewBox]="'0 0 ' + sp.W + ' ' + sp.H"
                         preserveAspectRatio="none" aria-hidden="true" data-testid="wealth-sparkline"
                         [ngClass]="trend() < 0 ? 'text-negative' : trend() > 0 ? 'text-positive' : 'text-surface-400'">
                        <polygon [attr.points]="sp.area" fill="currentColor" class="opacity-[0.12]" />
                        <polyline [attr.points]="sp.line" fill="none" stroke="currentColor" stroke-width="2.25"
                                  stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
                    </svg>
                }
            </div>
        }
    `,
})
export class WealthHeadlineComponent implements OnInit {
    private i18n = inject(I18nService);
    private dashboard = inject(DashboardService);
    protected wealth = inject(WealthViewService);

    condensed = input<boolean>(false);
    /** Router link the amount opens (home → Patrimoine). */
    openLink = input<unknown[] | null>(null);
    /** The point picked on the chart, or null. */
    scrub = input<WealthPoint | null>(null);

    readonly measures = WEALTH_MEASURES;
    readonly ranges = WEALTH_RANGES;
    readonly menu = signal<'measure' | 'range' | null>(null);

    /** The figure on screen: the picked day's, else today's. Null until the totals load. */
    readonly shown = computed<number | null>(() => this.scrub()?.value ?? this.wealth.current());

    /** -1 / 0 / +1. Rounded to the cent first: a 0,001 drift is not a trend. */
    readonly trend = computed(() => Math.sign(Math.round((this.wealth.change() ?? 0) * 100)));
    readonly sign = computed(() => this.trend() > 0 ? '+' : this.trend() < 0 ? '−' : '');
    readonly trendText = computed(() =>
        this.trend() > 0 ? 'text-positive' : this.trend() < 0 ? 'text-negative' : 'text-surface-500 dark:text-surface-400');
    readonly trendChip = computed(() =>
        this.trend() > 0 ? 'bg-positive/10 text-positive'
            : this.trend() < 0 ? 'bg-negative/10 text-negative'
            : 'bg-surface-500/10 text-surface-500 dark:text-surface-400');

    /** "27,9 %" / "27.9%": the size of the move; the arrow carries its direction. */
    readonly percent = computed(() => {
        const fr = this.i18n.lang() !== 'en';
        const n = new Intl.NumberFormat(fr ? 'fr-FR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
            .format(Math.abs(this.wealth.changePercent() ?? 0));
        return fr ? `${n} %` : `${n}%`;
    });

    readonly spark = computed(() => {
        const s = this.wealth.series();
        if (s.length < 2) return null;
        const W = 192, H = 56, pad = 6;
        const vals = s.map(p => p.value);
        const min = Math.min(...vals);
        const span = (Math.max(...vals) - min) || 1;
        const x = (i: number) => (i / (vals.length - 1)) * W;
        const y = (v: number) => H - pad - ((v - min) / span) * (H - 2 * pad);
        const line = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
        return { line, area: `0,${H} ${line} ${W},${H}`, W, H };
    });

    ngOnInit(): void {
        // Dedups with every other reader of the summary; paints from its snapshot.
        void this.dashboard.loadDashboard();
    }

    toggle(which: 'measure' | 'range'): void { this.menu.set(this.menu() === which ? null : which); }
    close(): void { this.menu.set(null); }

    @HostListener('document:keydown.escape')
    onEscape(): void { this.close(); }

    pickMeasure(m: WealthMeasure): void { this.wealth.setMeasure(m); this.close(); }
    pickRange(key: WealthRangeKey): void { this.wealth.setRange(key); this.close(); }

    dateOf(point: WealthPoint): string { return formatWealthDate(point.date, this.i18n.lang()); }
    abs(n: number): number { return Math.abs(n); }
    t(key: string): string { return this.i18n.t(key); }
}
