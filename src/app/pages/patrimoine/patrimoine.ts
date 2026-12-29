import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, OnDestroy, inject, signal, computed } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { WealthHeadlineComponent } from './components/wealth-headline';
import { WealthChartComponent } from './components/wealth-chart';
import { TooltipModule } from 'primeng/tooltip';
import { I18nService } from '../../i18n/i18n.service';
import { PatrimoineService, PatrimoineAssetItemDto } from '../service/patrimoine.service';
import { AssetsStateService } from '../service/assets-state.service';
import { Debt } from '../../core/services/api.service';
import { NavService } from '../../core/services/nav.service';
import { ShareContextService } from '../../core/services/share-context.service';
import { AppAmountComponent } from '../../core/components/app-amount.component';
import { CurrencyService } from '../../core/services/currency.service';
import { LoadErrorComponent } from '../../core/components/load-error.component';
import { UiCardComponent } from '../../core/ui';
import { DashboardService } from '../service/dashboard.service';
import { WEALTH_RANGES, WealthPoint, WealthRangeKey, WealthViewService } from '../service/wealth-view.service';
import { chartTheme } from '../../core/theme/chart-theme';
import { LayoutService } from '../../layout/service/layout.service';

interface CategoryGroupCard {
    id: string;
    label: string;
    icon: string;
    bg: string;
    totalValue: number;
    totalDeltaAbs: number;
    totalDeltaPct: number;
    assetCount: number;
    /** The holdings of the group, largest first (shown when the row is opened). */
    items: PatrimoineAssetItemDto[];
    /** The group's slot in the allocation bar (follows the entity, never its rank). */
    color: string;
    /** Share of gross assets, as printed: "65 %" in French, "65%" in English ("<1" under half a percent). */
    share: string;
}

interface LiabilityRow {
    id: number;
    name: string;
    /** EUR base */
    amount: number;
    /** "25 % remboursé · Prêt personnel" */
    detail: string;
}

// All asset groups share the same solid brand navy, the icon glyph
// differentiates the category, not the color. (Phase 2 identity rule.)
const GROUP_BG = '#1A2740';

// Allocation-bar segment colors come from the central chart palette
// (chartTheme().categorical), the single validated source for both modes.
// No local hex arrays: see core/theme/chart-theme.ts.

// Répartition colors come from the OMAAD brand categorical (chartTheme, the
// ochre-anchored jewel set validated with the dataviz six-checks in both
// modes) — not the Finary reference pastels. Fixed slot per category so color
// follows the entity, never its rank; literal navy #1A2740 is deliberately
// absent (fails the lightness band on white and vanishes on navy dark cards —
// steel blue is navy's chart-safe voice). 'other' takes the muted neutral.
const GROUP_SLOT: Record<string, number> = {
    real_estate:  0,   // ochre — the brand anchor
    stocks_bonds: 1,   // steel blue (navy's voice)
    savings:      2,   // gold
    crypto:       3,   // terracotta
    tontine:      4,   // teal
    mobile_money: 5,   // violet
};

// Group labels are resolved via i18n at render time (patrimoine.groups.<id>).
const GROUPS = [
    { id: 'real_estate',    icon: 'pi pi-building',   bg: GROUP_BG, categories: ['real_estate'] },
    { id: 'stocks_bonds',   icon: 'pi pi-chart-line', bg: GROUP_BG, categories: ['stocks_brvm', 'stocks_intl', 'fcp', 'bonds'] },
    { id: 'savings',        icon: 'pi pi-dollar',     bg: GROUP_BG, categories: ['savings_account', 'cash', 'life_insurance', 'retirement'] },
    { id: 'crypto',         icon: 'pi pi-bitcoin',    bg: GROUP_BG, categories: ['crypto'] },
    { id: 'tontine',        icon: 'pi pi-users',      bg: GROUP_BG, categories: ['tontine'] },
    { id: 'mobile_money',   icon: 'pi pi-mobile',     bg: GROUP_BG, categories: ['mobile_money'] },
    { id: 'other',          icon: 'pi pi-box',        bg: GROUP_BG, categories: ['business', 'vehicle', 'collectibles', 'commodities', 'other'] },
];

@Component({
    selector: 'app-patrimoine',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule, RouterLink, WealthHeadlineComponent, WealthChartComponent, TooltipModule,
              AppAmountComponent, LoadErrorComponent, UiCardComponent],
    template: `
        <div class="flex flex-col gap-4 md:gap-6">

            <!-- Wealth hero: the shared headline (same measure, period and
                 variation as the home hero), its curve from edge to edge of
                 the card, and the period pills. The amount is printed ONCE on
                 this page: assets and liabilities carry their own totals in
                 their card headers below. -->
            <app-ui-card padding="none" data-testid="wealth-hero">
                <div class="px-4 pt-4 md:px-6 md:pt-6">
                    <app-wealth-headline [scrub]="scrubPoint()" />
                </div>

                <div class="mt-3 h-[220px] md:h-[300px]">
                    @if (wealth.series().length >= 2) {
                        <app-wealth-chart class="h-full" [points]="wealth.series()"
                                          [label]="i18n.t('wealth.measure.' + wealth.measure() + '.label')"
                                          (scrub)="scrubIndex.set($event)" />
                    } @else if (wealth.seriesLoading()) {
                        <div class="h-full px-4 md:px-6 py-6 animate-pulse" aria-hidden="true">
                            <div class="h-full rounded-xl bg-surface-100 dark:bg-surface-800"></div>
                        </div>
                    } @else {
                        <div class="h-full flex flex-col items-center justify-center gap-3 px-6 text-center" data-testid="wealth-chart-empty">
                            <span class="w-11 h-11 rounded-full bg-surface-100 dark:bg-surface-800 flex items-center justify-center">
                                <i class="pi pi-chart-line text-lg text-surface-400" aria-hidden="true"></i>
                            </span>
                            <p class="text-sm text-surface-500 dark:text-surface-400 m-0">
                                {{ i18n.t(wealth.seriesError() ? 'wealth.chartError' : 'wealth.chartEmpty') }}
                            </p>
                        </div>
                    }
                </div>

                <div class="flex gap-1.5 px-4 pb-4 pt-2 md:px-6 md:pb-5" role="group" [attr.aria-label]="i18n.t('wealth.range.choose')" data-testid="wealth-range">
                    @for (r of ranges; track r.key) {
                        <button type="button" (click)="setRange(r.key)" [attr.aria-pressed]="wealth.rangeKey() === r.key"
                                class="omaad-press flex-1 sm:flex-none sm:min-w-[3.5rem] h-9 px-2 sm:px-4 rounded-full text-sm font-semibold whitespace-nowrap transition-colors"
                                [ngClass]="wealth.rangeKey() === r.key
                                    ? 'bg-brand-700 text-white dark:bg-surface-700 dark:text-surface-0'
                                    : 'text-surface-500 dark:text-surface-400 hover:bg-surface-100 dark:hover:bg-surface-800'">
                            {{ i18n.t('wealth.range.' + r.key + '.short') }}
                        </button>
                    }
                </div>
            </app-ui-card>

            <!-- The tab's two tools, as two equal pills: Analyse BRVM (Pro, your
                 side of the market) and the Marches hub. Same pair, same order
                 as the mobile app. The analysis hides in share mode, and the
                 remaining pill then takes the row. -->
            <div class="grid gap-2.5 sm:max-w-md" [ngClass]="share.active() ? 'grid-cols-1' : 'grid-cols-2'" data-testid="patrimoine-tools">
                @if (!share.active()) {
                    <a [routerLink]="nav.link('pages', 'patrimoine', 'analyse-brvm')" data-testid="patrimoine-analyse-brvm-link"
                       class="omaad-press inline-flex items-center justify-center gap-2 h-11 px-3 rounded-full text-sm font-semibold whitespace-nowrap no-underline
                              bg-surface-0 dark:bg-surface-900 border border-surface-200 dark:border-surface-800
                              text-surface-800 dark:text-surface-100 hover:bg-surface-100 dark:hover:bg-surface-800 transition-colors">
                        <i class="pi pi-chart-line text-sm" aria-hidden="true"></i>{{ i18n.t('patrimoine.brvmAnalysis.open') }}
                    </a>
                }
                <a [routerLink]="nav.link('pages', 'marches')" data-testid="patrimoine-markets-link"
                   class="omaad-press inline-flex items-center justify-center gap-2 h-11 px-3 rounded-full text-sm font-semibold whitespace-nowrap no-underline
                          bg-surface-0 dark:bg-surface-900 border border-surface-200 dark:border-surface-800
                          text-surface-800 dark:text-surface-100 hover:bg-surface-100 dark:hover:bg-surface-800 transition-colors">
                    <i class="pi pi-globe text-sm" aria-hidden="true"></i>{{ i18n.t('menu.markets') }}
                </a>
            </div>

            <!-- Assets on the left, liabilities and receivables on the right
                 from 1150px; one column below. -->
            <div class="grid grid-cols-1 min-[1150px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 md:gap-6 items-start">

                <!-- Actifs -->
                <app-ui-card padding="none" data-testid="patrimoine-assets">
                    <div class="flex items-baseline justify-between gap-3 px-4 pt-4 md:px-6 md:pt-5">
                        <h2 class="text-subheading font-bold text-surface-900 dark:text-surface-0 m-0">{{ i18n.t('patrimoine.assets.title') }}</h2>
                        @if (!loadingGroups() && !assetsLoadError()) {
                            <span class="font-semibold text-surface-900 dark:text-surface-0 tabular-nums" data-testid="patrimoine-assets-total">
                                <app-amount [value]="totalAssets()" [animate]="false" />
                            </span>
                        }
                    </div>

                    @if (loadingGroups()) {
                        <div class="px-4 md:px-6 py-4 space-y-3">
                            @for (i of [1,2,3,4]; track i) {
                                <div class="h-14 bg-surface-100 dark:bg-surface-800 rounded-xl animate-pulse"></div>
                            }
                        </div>
                    } @else if (assetsLoadError()) {
                        <div class="p-4 md:p-6"><app-load-error (retry)="retryAssets()" /></div>
                    } @else if (categoryGroups().length === 0 && aiPendingAssets().length === 0) {
                        <!-- Activation moment: an empty portfolio must drive the user
                             straight into the add-asset wizard, not dead-end. -->
                        <div class="flex flex-col items-center justify-center py-12 px-6 text-center">
                            <div class="w-16 h-16 rounded-full bg-brand-100 dark:bg-brand-700/20 flex items-center justify-center mb-4">
                                <i class="pi pi-box text-2xl text-brand-700 dark:text-ochre-400"></i>
                            </div>
                            <h3 class="text-subheading font-semibold text-surface-900 dark:text-surface-0 mb-1">{{ i18n.t('patrimoine.emptyStateTitle') }}</h3>
                            <p class="text-surface-500 dark:text-surface-400 text-sm max-w-sm mb-5">{{ i18n.t('patrimoine.emptyStateDesc') }}</p>
                            <button (click)="navigateToAddAsset()"
                                    class="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-sm font-semibold transition-colors">
                                <i class="pi pi-plus text-xs"></i>{{ i18n.t('patrimoine.addFirstAsset') }}
                            </button>
                        </div>
                    } @else {
                        <!-- Allocation at a glance: one bar, one segment per group, in the
                             order of the rows below. Each row repeats its segment's color
                             as a dot beside its share, so identity is never color alone. -->
                        @if (categoryGroups().length > 0) {
                            <div class="flex gap-0.5 h-2.5 mx-4 md:mx-6 mt-4 rounded-full overflow-hidden" role="img"
                                 [attr.aria-label]="allocationAria()" data-testid="patrimoine-allocation-bar">
                                @for (group of categoryGroups(); track group.id) {
                                    <div class="h-full min-w-[4px] basis-0" [style.flex-grow]="group.totalValue" [style.backgroundColor]="group.color"
                                         [pTooltip]="group.label + ' · ' + group.share" tooltipPosition="top"></div>
                                }
                            </div>
                        }

                        <!-- Optimistic AI writes (PERF-3): an asset the assistant is
                             creating right now, rendered the moment its tool call
                             streams and replaced by the real row when the write lands
                             (or removed if it fails; the chat card carries the error). -->
                        @for (p of aiPendingAssets(); track p.cardId) {
                            <div class="flex items-center justify-between gap-3 mx-4 md:mx-6 mt-4 p-3 rounded-xl border border-dashed border-brand-300/60 dark:border-brand-700/60">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-brand-100 dark:bg-brand-700/20 animate-pulse">
                                        <i class="pi pi-sparkles text-brand-700 dark:text-ochre-400"></i>
                                    </div>
                                    <div class="min-w-0">
                                        <div class="font-semibold text-surface-900 dark:text-surface-0 truncate">
                                            {{ p.label || i18n.t('patrimoine.aiPendingLabel') }}
                                        </div>
                                        <div class="text-surface-500 dark:text-surface-400 text-sm">{{ i18n.t('patrimoine.aiPending') }}</div>
                                    </div>
                                </div>
                                <i class="pi pi-spin pi-spinner text-surface-400 shrink-0"></i>
                            </div>
                        }

                        <ul class="list-none m-0 p-0 mt-2 divide-y divide-surface-100 dark:divide-surface-800">
                            @for (group of categoryGroups(); track group.id) {
                                <li>
                                    <!-- A group opens in place onto its holdings. -->
                                    <button type="button" (click)="toggleGroup(group.id)" [attr.aria-expanded]="isOpen(group.id)"
                                            [attr.data-testid]="'patrimoine-group-' + group.id"
                                            class="w-full flex items-center justify-between gap-3 px-4 md:px-6 py-3.5 text-left transition-colors
                                                   hover:bg-surface-50 dark:hover:bg-surface-800/60">
                                        <span class="flex items-center gap-3 min-w-0">
                                            <span class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" [style.background]="group.bg">
                                                <i [class]="group.icon" class="text-white" aria-hidden="true"></i>
                                            </span>
                                            <span class="min-w-0">
                                                <span class="block font-semibold text-surface-900 dark:text-surface-0 truncate">{{ group.label }}</span>
                                                <span class="flex items-center gap-1.5 text-surface-500 dark:text-surface-400 text-sm">
                                                    <span class="w-2 h-2 rounded-full shrink-0" [style.backgroundColor]="group.color" aria-hidden="true"></span>
                                                    <span class="truncate">{{ group.assetCount }} {{ group.assetCount > 1 ? i18n.t('patrimoine.units.assetOther') : i18n.t('patrimoine.units.assetOne') }} · {{ group.share }}</span>
                                                </span>
                                            </span>
                                        </span>
                                        <span class="flex items-center gap-3 shrink-0">
                                            <span class="text-right">
                                                <span class="block font-bold text-surface-900 dark:text-surface-0 tabular-nums">
                                                    <app-amount [value]="group.totalValue" [animate]="false" />
                                                </span>
                                                @if (group.totalDeltaAbs !== 0) {
                                                    <span class="block text-xs font-medium tabular-nums"
                                                          [ngClass]="group.totalDeltaAbs >= 0 ? 'text-positive' : 'text-negative'">
                                                        <app-amount [value]="group.totalDeltaAbs" [prefix]="group.totalDeltaAbs >= 0 ? '+' : '−'" [animate]="false" />
                                                    </span>
                                                }
                                            </span>
                                            <i class="pi pi-chevron-down text-surface-400 text-xs transition-transform duration-200"
                                               [ngClass]="isOpen(group.id) ? 'rotate-180' : ''" aria-hidden="true"></i>
                                        </span>
                                    </button>

                                    @if (isOpen(group.id)) {
                                        <div class="omaad-fade-in pb-2" [attr.data-testid]="'patrimoine-holdings-' + group.id">
                                            @for (asset of group.items; track asset.id) {
                                                <a [routerLink]="nav.link('pages', 'patrimoine', 'assets', asset.id)"
                                                   class="flex items-center justify-between gap-3 pl-[4.25rem] md:pl-[4.75rem] pr-4 md:pr-6 py-2.5 no-underline transition-colors
                                                          hover:bg-surface-50 dark:hover:bg-surface-800/60">
                                                    <span class="min-w-0">
                                                        <span class="block text-sm font-medium text-surface-900 dark:text-surface-0 truncate">{{ asset.name }}</span>
                                                        @if (holdingDetail(asset, group); as detail) {
                                                            <span class="block text-xs text-surface-500 dark:text-surface-400 truncate">{{ detail }}</span>
                                                        }
                                                    </span>
                                                    <span class="flex items-center gap-3 shrink-0">
                                                        <span class="text-sm font-semibold text-surface-900 dark:text-surface-0 tabular-nums">
                                                            <app-amount [value]="asset.value" [animate]="false" />
                                                        </span>
                                                        <i class="pi pi-chevron-right text-surface-400 text-[10px]" aria-hidden="true"></i>
                                                    </span>
                                                </a>
                                            }
                                            <a [routerLink]="nav.link('pages', 'patrimoine', 'category', group.id)"
                                               [attr.data-testid]="'patrimoine-category-link-' + group.id"
                                               class="inline-flex items-center gap-1.5 ml-[4.25rem] md:ml-[4.75rem] mt-1 py-1.5 text-sm font-semibold no-underline
                                                      text-brand-700 dark:text-ochre-400 hover:underline">
                                                {{ i18n.t('wealth.seeCategory') }}<i class="pi pi-arrow-right text-[10px]" aria-hidden="true"></i>
                                            </a>
                                        </div>
                                    }
                                </li>
                            }
                        </ul>

                        @if (hasMultiCurrency()) {
                            <!-- Currency exposure: where the assets sit across currencies -->
                            <div class="px-4 md:px-6 py-4 border-t border-surface-100 dark:border-surface-800">
                                <div class="text-surface-500 dark:text-surface-400 text-xs mb-2">{{ i18n.t('patrimoine.currencyExposure') }}</div>
                                <div class="flex h-2 rounded-full overflow-hidden mb-2">
                                    @for (e of currencyExposure(); track e.currency; let i = $index) {
                                        <div [style.width.%]="e.pct"
                                             [ngClass]="i === 0 ? 'bg-brand-700' : i === 1 ? 'bg-ochre-500' : 'bg-surface-400'"></div>
                                    }
                                </div>
                                <div class="flex flex-wrap gap-x-4 gap-y-1">
                                    @for (e of currencyExposure(); track e.currency; let i = $index) {
                                        <span class="inline-flex items-center gap-1.5 text-xs text-surface-600 dark:text-surface-300">
                                            <span class="w-2 h-2 rounded-full"
                                                  [ngClass]="i === 0 ? 'bg-brand-700' : i === 1 ? 'bg-ochre-500' : 'bg-surface-400'"></span>
                                            <span class="font-semibold">{{ e.currency }}</span>
                                            <span class="text-surface-400">{{ e.pct }}%</span>
                                        </span>
                                    }
                                </div>
                            </div>
                        }
                    }
                </app-ui-card>

                <div class="flex flex-col gap-4 md:gap-6 min-w-0">
                    <!-- Passifs: debt by debt, the same set the net worth deducts. -->
                    <app-ui-card padding="none" data-testid="patrimoine-liabilities">
                        <div class="flex items-baseline justify-between gap-3 px-4 pt-4 md:px-6 md:pt-5">
                            <h2 class="text-subheading font-bold text-surface-900 dark:text-surface-0 m-0">{{ i18n.t('patrimoine.liabilities') }}</h2>
                            @if (!loadingDebts() && totalDebts() > 0) {
                                <span class="font-semibold text-negative tabular-nums" data-testid="patrimoine-liabilities-total">
                                    <app-amount [value]="totalDebts()" prefix="−" [animate]="false" />
                                </span>
                            }
                        </div>

                        @if (loadingDebts()) {
                            <div class="px-4 md:px-6 py-4"><div class="h-14 bg-surface-100 dark:bg-surface-800 rounded-xl animate-pulse"></div></div>
                        } @else if (debtsLoadError()) {
                            <div class="p-4 md:p-6"><app-load-error (retry)="retryDebts()" /></div>
                        } @else if (liabilities().length === 0 && tontineCommitments() === 0) {
                            <div class="px-4 md:px-6 pt-3 pb-5">
                                <p class="text-sm text-surface-500 dark:text-surface-400 m-0">{{ i18n.t('wealth.noDebts') }}</p>
                                <a [routerLink]="nav.link('pages', 'debts')"
                                   class="inline-flex items-center gap-1.5 mt-3 text-sm font-semibold no-underline text-brand-700 dark:text-ochre-400 hover:underline">
                                    {{ i18n.t('wealth.addDebt') }}<i class="pi pi-arrow-right text-[10px]" aria-hidden="true"></i>
                                </a>
                            </div>
                        } @else {
                            <ul class="list-none m-0 p-0 mt-2 divide-y divide-surface-100 dark:divide-surface-800">
                                @for (debt of shownLiabilities(); track debt.id) {
                                    <li>
                                        <a [routerLink]="nav.link('pages', 'debts', debt.id)" data-testid="patrimoine-liability"
                                           class="flex items-center justify-between gap-3 px-4 md:px-6 py-3.5 no-underline transition-colors
                                                  hover:bg-surface-50 dark:hover:bg-surface-800/60">
                                            <span class="flex items-center gap-3 min-w-0">
                                                <span class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style="background: #B0463E">
                                                    <i class="pi pi-credit-card text-white" aria-hidden="true"></i>
                                                </span>
                                                <span class="min-w-0">
                                                    <span class="block font-semibold text-surface-900 dark:text-surface-0 truncate">{{ debt.name }}</span>
                                                    <span class="block text-surface-500 dark:text-surface-400 text-sm">{{ debt.detail }}</span>
                                                </span>
                                            </span>
                                            <span class="flex items-center gap-3 shrink-0">
                                                <span class="font-bold text-negative tabular-nums"><app-amount [value]="debt.amount" prefix="−" [animate]="false" /></span>
                                                <i class="pi pi-chevron-right text-surface-400 text-xs" aria-hidden="true"></i>
                                            </span>
                                        </a>
                                    </li>
                                }
                                @if (tontineCommitments() > 0) {
                                    <!-- P1-4: what is still owed to the group after the pot was received. -->
                                    <li>
                                        <a [routerLink]="nav.link('pages', 'patrimoine', 'category', 'tontine')"
                                           class="flex items-center justify-between gap-3 px-4 md:px-6 py-3.5 no-underline transition-colors
                                                  hover:bg-surface-50 dark:hover:bg-surface-800/60">
                                            <span class="flex items-center gap-3 min-w-0">
                                                <span class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-ochre-500">
                                                    <i class="pi pi-sync text-warm-900" aria-hidden="true"></i>
                                                </span>
                                                <span class="min-w-0">
                                                    <span class="block font-semibold text-surface-900 dark:text-surface-0 truncate">{{ i18n.t('patrimoine.tontineCommitments') }}</span>
                                                    <span class="block text-surface-500 dark:text-surface-400 text-sm">{{ i18n.t('patrimoine.tontineCommitmentsHint') }}</span>
                                                </span>
                                            </span>
                                            <span class="flex items-center gap-3 shrink-0">
                                                <span class="font-bold text-negative tabular-nums"><app-amount [value]="tontineCommitments()" prefix="−" [animate]="false" /></span>
                                                <i class="pi pi-chevron-right text-surface-400 text-xs" aria-hidden="true"></i>
                                            </span>
                                        </a>
                                    </li>
                                }
                            </ul>
                            <div class="px-4 md:px-6 py-3 border-t border-surface-100 dark:border-surface-800">
                                <a [routerLink]="nav.link('pages', 'debts')" data-testid="patrimoine-debts-link"
                                   class="inline-flex items-center gap-1.5 text-sm font-semibold no-underline text-brand-700 dark:text-ochre-400 hover:underline">
                                    {{ liabilities().length > shownLiabilities().length
                                        ? i18n.t('wealth.seeAllDebts', { n: liabilities().length })
                                        : i18n.t('wealth.manageDebts') }}
                                    <i class="pi pi-arrow-right text-[10px]" aria-hidden="true"></i>
                                </a>
                            </div>
                        }
                    </app-ui-card>

                    <!-- Receivables: money lent out. Shown, but outside net worth
                         (the server does not count it), and the card says so. -->
                    @if (receivablesCount() > 0) {
                        <a [routerLink]="nav.link('pages', 'debts')" class="block no-underline" data-testid="patrimoine-receivables">
                            <app-ui-card padding="none" [interactive]="true" innerClass="flex items-center justify-between gap-3 px-4 md:px-6 py-4">
                                <span class="flex items-center gap-3 min-w-0">
                                    <span class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-positive/15 text-positive">
                                        <i class="pi pi-arrow-down-left" aria-hidden="true"></i>
                                    </span>
                                    <span class="min-w-0">
                                        <span class="block font-semibold text-surface-900 dark:text-surface-0 truncate">{{ i18n.t('wealth.owedToYou') }}</span>
                                        <span class="block text-surface-500 dark:text-surface-400 text-sm">
                                            {{ receivablesCount() > 1
                                                ? i18n.t('wealth.loansGrantedOther', { n: receivablesCount() })
                                                : i18n.t('wealth.loansGrantedOne') }}
                                        </span>
                                    </span>
                                </span>
                                <span class="flex items-center gap-3 shrink-0">
                                    <span class="font-bold text-surface-900 dark:text-surface-0 tabular-nums"><app-amount [value]="receivablesTotal()" [animate]="false" /></span>
                                    <i class="pi pi-chevron-right text-surface-400 text-xs" aria-hidden="true"></i>
                                </span>
                            </app-ui-card>
                        </a>
                    }
                </div>
            </div>

        </div>
    `
})
export class Patrimoine implements OnInit, OnDestroy {
    private router = inject(Router);
    protected nav = inject(NavService);
    protected share = inject(ShareContextService);
    i18n = inject(I18nService);
    private patrimoineService = inject(PatrimoineService);
    private currencyService = inject(CurrencyService);
    private stateService = inject(AssetsStateService);
    private layoutService = inject(LayoutService);
    private dashboardService = inject(DashboardService);
    protected wealth = inject(WealthViewService);
    private subscription?: Subscription;

    // ── Wealth hero ──
    readonly ranges = WEALTH_RANGES;
    /** Index of the point under the pointer on the curve, or null. */
    scrubIndex = signal<number | null>(null);
    scrubPoint = computed<WealthPoint | null>(() => {
        const i = this.scrubIndex();
        return i === null ? null : this.wealth.series()[i] ?? null;
    });

    setRange(key: WealthRangeKey): void {
        this.scrubIndex.set(null);
        this.wealth.setRange(key);
    }

    /** Optimistic AI asset creates (PERF-3): rendered as pending rows above
     *  the category groups while the assistant's write is in flight. */
    readonly aiPendingAssets = this.stateService.pendingAiAssets;

    loadingGroups = signal(true);
    loadingDebts = signal(true);
    assetsLoadError = signal(false);
    debtsLoadError = signal(false);
    allAssets = signal<PatrimoineAssetItemDto[]>([]);
    debts = signal<Debt[]>([]);

    /** Asset groups, largest first, each with its holdings and its bar color. */
    categoryGroups = computed<CategoryGroupCard[]>(() => {
        const assets = this.allAssets();
        // Reactive to the theme toggle: isDarkTheme() is a signal, so a flip
        // recolors the segments with the mode's validated brand set.
        const theme = chartTheme(this.layoutService.isDarkTheme());
        const total = assets.reduce((s, a) => s + a.value, 0);
        return GROUPS
            .map(g => {
                const items = assets.filter(a => g.categories.includes(a.category ?? '')).sort((a, b) => b.value - a.value);
                if (items.length === 0) return null;
                const totalValue = items.reduce((s, i) => s + i.value, 0);
                const totalDeltaAbs = items.reduce((s, i) => s + (i.deltaAbs ?? 0), 0);
                const purchaseTotal = items.reduce((s, i) => s + Math.max(0, i.value - (i.deltaAbs ?? 0)), 0);
                const totalDeltaPct = purchaseTotal > 0 ? (totalDeltaAbs / purchaseTotal) * 100 : 0;
                const label = this.i18n.t('patrimoine.groups.' + g.id);
                return {
                    ...g, label, totalValue, totalDeltaAbs, totalDeltaPct, assetCount: items.length, items,
                    color: g.id in GROUP_SLOT ? theme.categorical[GROUP_SLOT[g.id]] : theme.series.muted,
                    share: this.sharePctLabel(total > 0 ? (totalValue / total) * 100 : 0) + (this.i18n.lang() === 'en' ? '%' : ' %'),
                } as CategoryGroupCard;
            })
            .filter((g): g is CategoryGroupCard => g !== null)
            .sort((a, b) => b.totalValue - a.totalValue);
    });

    /** "Immobilier 65 %, Épargne 25 %, …" for the allocation bar. */
    allocationAria = computed(() =>
        `${this.i18n.t('patrimoine.allocation')}: ${this.categoryGroups().map(g => `${g.label} ${g.share}`).join(', ')}`);

    /** Groups opened onto their holdings. */
    private openGroups = signal<ReadonlySet<string>>(new Set());
    isOpen(id: string): boolean { return this.openGroups().has(id); }
    toggleGroup(id: string): void {
        const next = new Set(this.openGroups());
        if (!next.delete(id)) next.add(id);
        this.openGroups.set(next);
    }

    /** Second line of a holding: where it is held, else its category when that
     *  says more than the group it already sits under. */
    holdingDetail(asset: PatrimoineAssetItemDto, group: CategoryGroupCard): string {
        if (asset.institution) return asset.institution;
        const key = 'assetCategories.' + asset.category;
        const label = this.i18n.t(key);
        return label === key || label === group.label ? '' : label;
    }

    totalAssets = computed(() => this.allAssets().reduce((s, a) => s + a.value, 0));

    /**
     * What the net worth deducts, debt by debt: the server's rule (owed by the
     * user, active, not paid off). The page used to count every "i owe" debt,
     * closed ones included, which is one way its net worth drifted from the
     * home hero's. Debts are stored in their native currency: converted to the
     * EUR base to sum and to sort.
     */
    liabilities = computed<LiabilityRow[]>(() => this.debts()
        .filter(d => d.type === 'i_owe' && d.is_active && !d.is_paid_off)
        .map(d => {
            const parts = [this.i18n.t('wealth.repaid', { pct: Math.round(d.progress_percentage ?? 0) })];
            if (d.category && d.category !== 'other') parts.push(this.i18n.t('debts.categories.' + d.category));
            return {
                id: d.id,
                name: d.name,
                amount: this.currencyService.toEurFromNative(d.current_amount, d.currency),
                detail: parts.join(' · '),
            };
        })
        .sort((a, b) => b.amount - a.amount));
    /** The four largest; the footer link leads to the rest. */
    shownLiabilities = computed(() => this.liabilities().slice(0, 4));
    loanTotal = computed(() => this.liabilities().reduce((s, d) => s + d.amount, 0));
    /** P1-4: unpaid turns of tontines whose pot was received (owed to the group). */
    tontineCommitments = computed(() => this.allAssets().reduce((s, a) => s + (a.tontineCommitment ?? 0), 0));
    /** The header total is the summary's (the figure the headline deducts), so
     *  the two cannot disagree; the list's own sum only stands in before it loads. */
    totalDebts = computed(() => this.dashboardService.summaryData()?.total_debts ?? (this.loanTotal() + this.tontineCommitments()));

    /** Money lent out and still due. Outside net worth, shown on its own card. */
    private receivables = computed(() => this.debts().filter(d => d.type === 'owed_to_me' && d.is_active && !d.is_paid_off));
    receivablesCount = computed(() => this.receivables().length);
    receivablesTotal = computed(() => this.receivables()
        .reduce((s, d) => s + this.currencyService.toEurFromNative(d.current_amount, d.currency), 0));

    // ── Currency exposure, how net worth splits across currencies ──
    // Shown only when the user actually holds more than one currency.
    currencyExposure = computed(() => {
        const byCcy: Record<string, number> = {};
        for (const a of this.allAssets()) {
            const c = (a.currency || 'EUR').toUpperCase();
            byCcy[c] = (byCcy[c] ?? 0) + a.value; // value is EUR base
        }
        const total = Object.values(byCcy).reduce((s, v) => s + v, 0);
        if (total <= 0) return [];
        return Object.entries(byCcy)
            .map(([currency, eur]) => ({ currency, eur, pct: Math.round((eur / total) * 100) }))
            .sort((a, b) => b.eur - a.eur);
    });
    hasMultiCurrency = computed(() => this.currencyExposure().length > 1);

    /** "0 %" is a lie for a non-empty category (reference rule): <0.5 → "<1". */
    private sharePctLabel(share: number): string {
        if (share > 0 && share < 0.5) return '<1';
        if (share > 0 && share < 1) return '1';
        return String(Math.round(share));
    }

    async ngOnInit() {
        await Promise.all([this.loadAssets(), this.loadDebts()]);

        this.subscription = this.stateService.assetsUpdated$.subscribe(() => {
            this.loadAssets();
        });
        this.subscription.add(this.stateService.debtsUpdated$.subscribe(() => {
            this.loadDebts();
        }));
    }

    ngOnDestroy() {
        this.subscription?.unsubscribe();
    }

    private async loadAssets() {
        // No-flash revisit: render the cached list synchronously and only show
        // the skeleton on a cold first load (nothing cached yet). The awaited
        // getAssets() still refreshes in the background (stale-while-revalidate).
        const cached = this.patrimoineService.getCachedAssets();
        if (cached.length) this.allAssets.set(cached);
        this.loadingGroups.set(!this.patrimoineService.hasCachedAssets());
        try {
            const items = await this.patrimoineService.getAssets();
            this.allAssets.set(items);
            this.assetsLoadError.set(false);
        } catch (error) {
            console.error('Error loading assets:', error);
            // Explicit error+retry, a fake-empty portfolio reads as data loss.
            if (this.allAssets().length === 0) this.assetsLoadError.set(true);
        } finally {
            this.loadingGroups.set(false);
        }
    }

    private async loadDebts() {
        // No-flash revisit: hydrate from the cached debt list synchronously and
        // only skeleton on a cold first load; getDebts() refreshes in the bg.
        if (this.patrimoineService.hasCachedDebts()) this.debts.set(this.patrimoineService.getCachedDebts());
        this.loadingDebts.set(!this.patrimoineService.hasCachedDebts());
        try {
            const debts = await this.patrimoineService.getDebts();
            this.debts.set(debts);
            this.debtsLoadError.set(false);
        } catch (error) {
            console.error('Error loading debts:', error);
            // Explicit error+retry, "no debts" on failure understates liabilities.
            if (this.debts().length === 0) this.debtsLoadError.set(true);
        } finally {
            this.loadingDebts.set(false);
        }
    }

    retryAssets() {
        this.loadAssets();
    }

    retryDebts() {
        this.loadDebts();
    }

    navigateToAddAsset() {
        this.nav.go('pages', 'patrimoine', 'add-asset');
    }
}
