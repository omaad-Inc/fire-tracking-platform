import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { CurrencyService } from '../../../core/services/currency.service';
import { WealthPoint } from '../../service/wealth-view.service';

let chartSeq = 0;

/**
 * The wealth curve: one line, a soft area under it, and two dashed guides that
 * name the highest and the lowest value of the window. No axis, no grid: the
 * headline above carries the number, the guides carry the scale.
 *
 * Hovering (or dragging a finger across) picks a point: a hairline and a dot
 * mark it here, and `scrub` hands its index to the parent, which shows that
 * day's value in the headline. One place for the number, as on the mobile app.
 *
 * Plain SVG rather than Chart.js: the line is stretched to the card edges with
 * preserveAspectRatio="none" (non-scaling stroke), while everything that must
 * not stretch (labels, the dot) is HTML placed in percentages over it.
 */
@Component({
    selector: 'app-wealth-chart',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'block' },
    template: `
        <div class="relative h-full w-full select-none text-brand-700 dark:text-ochre-400"
             role="img" [attr.aria-label]="ariaLabel()" data-testid="wealth-chart">
            <!-- 24px above and below the plot hold the guide labels. -->
            <div class="absolute inset-x-0 top-6 bottom-6 wealth-plot"
                 (pointermove)="onMove($event)" (pointerdown)="onMove($event)"
                 (pointerleave)="clear()" (pointercancel)="clear()" (pointerup)="onUp($event)">
                @if (geo(); as g) {
                    @for (k of [revealKey()]; track k) {
                        <svg class="absolute inset-0 h-full w-full wealth-reveal" viewBox="0 0 1000 1000"
                             preserveAspectRatio="none" aria-hidden="true">
                            <defs>
                                <linearGradient [attr.id]="gradientId" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0" stop-color="currentColor" stop-opacity="0.14" />
                                    <stop offset="1" stop-color="currentColor" stop-opacity="0" />
                                </linearGradient>
                            </defs>
                            <polygon [attr.points]="g.area" [attr.fill]="'url(#' + gradientId + ')'" />
                            <polyline [attr.points]="g.line" fill="none" stroke="currentColor" stroke-width="2"
                                      stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
                        </svg>
                    }

                    <!-- High / low guides. Labels sit outside the plot, at the right edge. -->
                    <div class="absolute inset-x-0 top-0 border-t border-dashed border-surface-300 dark:border-surface-700" aria-hidden="true"></div>
                    <span class="absolute right-4 md:right-6 bottom-full mb-1 text-[11px] leading-none font-medium tabular-nums text-surface-500 dark:text-surface-400"
                          data-testid="wealth-chart-high">{{ highLabel() }}</span>
                    @if (!g.flat) {
                        <div class="absolute inset-x-0 bottom-0 border-t border-dashed border-surface-300 dark:border-surface-700" aria-hidden="true"></div>
                        <span class="absolute right-4 md:right-6 top-full mt-1 text-[11px] leading-none font-medium tabular-nums text-surface-500 dark:text-surface-400"
                              data-testid="wealth-chart-low">{{ lowLabel() }}</span>
                    }

                    @if (cursor(); as c) {
                        <div class="absolute inset-y-0 w-px bg-surface-400 dark:bg-surface-500 pointer-events-none" [style.left.%]="c.x" aria-hidden="true"></div>
                        <div class="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-current ring-2 ring-surface-0 dark:ring-surface-900 pointer-events-none"
                             [style.left.%]="c.x" [style.top.%]="c.y" aria-hidden="true"></div>
                    }
                }
            </div>
        </div>
    `,
    styles: [`
        /* Horizontal drags scrub the curve; vertical ones still scroll the page. */
        .wealth-plot { touch-action: pan-y; cursor: crosshair; }
        .wealth-reveal { animation: wealth-reveal 520ms cubic-bezier(0.22, 1, 0.36, 1) both; }
        @keyframes wealth-reveal {
            from { clip-path: inset(0 100% 0 0); }
            to   { clip-path: inset(0 0 0 0); }
        }
        @media (prefers-reduced-motion: reduce) {
            .wealth-reveal { animation: none; }
        }
    `],
})
export class WealthChartComponent {
    private cs = inject(CurrencyService);

    /** The window to draw, oldest first. Fewer than two points draws nothing. */
    points = input.required<readonly WealthPoint[]>();
    /** What the curve measures, for assistive technology ("Patrimoine net"). */
    label = input<string>('');

    /** Index of the point under the pointer, or null when it leaves. */
    scrub = output<number | null>();

    readonly gradientId = `wealth-area-${++chartSeq}`;
    private readonly active = signal<number | null>(null);

    private readonly bounds = computed(() => {
        const values = this.points().map(p => p.value);
        return { min: Math.min(...values), max: Math.max(...values) };
    });

    /** Polyline + area geometry in a 1000 x 1000 box stretched to the plot. */
    readonly geo = computed(() => {
        const pts = this.points();
        if (pts.length < 2) return null;
        const { min, max } = this.bounds();
        const flat = max === min;
        const n = pts.length;
        const x = (i: number) => (i / (n - 1)) * 1000;
        // A flat series sits on the top guide rather than dividing by zero.
        const y = (v: number) => flat ? 0 : (1 - (v - min) / (max - min)) * 1000;
        const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
        return { line, area: `0,1000 ${line} 1000,1000`, flat };
    });

    /** Redraw the line from the left whenever the window itself changes. */
    readonly revealKey = computed(() => {
        const pts = this.points();
        return pts.length ? `${pts[0].date}|${pts[pts.length - 1].date}|${pts.length}|${this.bounds().max}|${this.bounds().min}` : '';
    });

    // cs.format masks under privacy mode, so the guides never leak the scale.
    readonly highLabel = computed(() => this.cs.format(this.bounds().max, 0));
    readonly lowLabel = computed(() => this.cs.format(this.bounds().min, 0));

    readonly cursor = computed(() => {
        const i = this.active();
        const pts = this.points();
        if (i === null || i >= pts.length || pts.length < 2) return null;
        const { min, max } = this.bounds();
        return {
            x: (i / (pts.length - 1)) * 100,
            y: max === min ? 0 : (1 - (pts[i].value - min) / (max - min)) * 100,
        };
    });

    readonly ariaLabel = computed(() => {
        const pts = this.points();
        if (pts.length < 2) return this.label();
        return `${this.label()}: ${this.cs.format(pts[0].value, 0)} → ${this.cs.format(pts[pts.length - 1].value, 0)}`;
    });

    onMove(event: PointerEvent): void {
        const n = this.points().length;
        if (n < 2) return;
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        this.set(Math.round(ratio * (n - 1)));
    }

    /** A finger lifting ends the scrub; a mouse button releasing does not. */
    onUp(event: PointerEvent): void {
        if (event.pointerType !== 'mouse') this.clear();
    }

    clear(): void { this.set(null); }

    private set(index: number | null): void {
        if (this.active() === index) return;
        this.active.set(index);
        this.scrub.emit(index);
    }
}
