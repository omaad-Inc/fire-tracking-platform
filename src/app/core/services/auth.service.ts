import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpContext } from '@angular/common/http';
import { Router } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { SKIP_AUTH } from '../interceptors/http-context.tokens';
import { Observable, tap, catchError, throwError, of, map, finalize, shareReplay } from 'rxjs';
import { environment } from '../../../environments/environment';
import { TokenService, User } from './token.service';
import { CACHE_RESET } from './cache-reset.token';
import { FeedbackService } from '../ui/feedback.service';
import { I18nService } from '../../i18n/i18n.service';

export interface LoginRequest {
    email: string;
    password: string;
}

export interface RegisterRequest {
    email: string;
    password: string;
    first_name?: string;
    last_name?: string;
    preferred_currency?: string;
    preferred_language?: string;
}

export interface AuthResponse {
    access_token?: string | null;
    token_type: string;
    mfa_required?: boolean;
    mfa_token?: string;
}

/** Register outcome (S10-SEC-1). Dual-shape on purpose: the new backend
 *  returns verification_required with NO token (the emailed link is the
 *  first login); an older backend still returns a token. */
export interface RegisterResponse extends AuthResponse {
    verification_required?: boolean;
    email?: string;
    /** Echoed ONLY when the backend runs with VERIFY_DEV_ECHO (local/e2e) —
     *  null in production. Lets a dev auto-fill the code screen. */
    dev_verification_code?: string | null;
}

export interface TwoFactorSetup {
    secret: string;
    otpauth_uri: string;
    qr_data_uri: string;
}

export interface TwoFactorStatus {
    enabled: boolean;
}

export interface LoginEventEntry {
    id: number;
    method: string;      // password | otp | 2fa | google
    ip: string | null;
    user_agent: string | null;
    created_at: string;
}

export interface OAuthStatus {
    google_configured: boolean;
}

@Injectable({
    providedIn: 'root'
})
export class AuthService {
    private http = inject(HttpClient);
    private tokenService = inject(TokenService);
    private router = inject(Router);
    private cacheReset = inject(CACHE_RESET);
    private feedback = inject(FeedbackService);
    private i18n = inject(I18nService);
    // Optional: absent in unit tests and in builds without the service worker.
    private swPush = inject(SwPush, { optional: true });
    /** This browser's live web-push subscription, cached so logout can drop it
     *  synchronously (the SwPush observable is async, and the bearer the
     *  server-side delete needs is gone right after). */
    private pushSub: PushSubscription | null = null;

    constructor() {
        this.swPush?.subscription.subscribe({
            next: sub => { this.pushSub = sub; },
            error: () => { /* no service worker: nothing to drop */ },
        });
    }

    private apiUrl = environment.apiUrl;

    /**
     * Broadcast a cache-clear to every feature service (they subscribe to
     * CACHE_RESET and clear themselves). No core → pages import needed, so a
     * newly added cached service can't be forgotten here.
     */
    private clearAllCaches(): void {
        this.cacheReset.next();
    }

    /**
     * Register a new user with email/password
     */
    register(data: RegisterRequest): Observable<RegisterResponse> {
        return this.http.post<RegisterResponse>(`${this.apiUrl}/auth/register`, data).pipe(
            tap(response => {
                this.clearAllCaches();
                if (response.access_token) this.tokenService.setToken(response.access_token);
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Login with email/password (JSON body)
     */
    login(data: LoginRequest): Observable<AuthResponse> {
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/login/json`, data).pipe(
            tap(response => {
                // When 2FA is on, the server returns a challenge (mfa_required)
                // instead of a token, the login component then asks for a code.
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                } else if (!response?.mfa_required) {
                    console.error('Login response missing access_token');
                }
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Second login step: exchange the mfa_token + a TOTP (or backup) code for
     * a real access token.
     */
    verify2fa(mfaToken: string, code: string): Observable<AuthResponse> {
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/2fa/verify`, { mfa_token: mfaToken, code }).pipe(
            tap(response => {
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                }
            }),
            catchError(this.handleError)
        );
    }

    // ── 2FA management (authenticated) ──────────────────────────────────────
    get2faStatus(): Observable<TwoFactorStatus> {
        return this.http.get<TwoFactorStatus>(`${this.apiUrl}/auth/2fa/status`).pipe(catchError(this.handleError));
    }

    setup2fa(): Observable<TwoFactorSetup> {
        return this.http.post<TwoFactorSetup>(`${this.apiUrl}/auth/2fa/setup`, {}).pipe(catchError(this.handleError));
    }

    enable2fa(code: string): Observable<{ backup_codes: string[] }> {
        return this.http.post<{ backup_codes: string[] }>(`${this.apiUrl}/auth/2fa/enable`, { code }).pipe(catchError(this.handleError));
    }

    /** Disable 2FA. Local accounts must also confirm their password (P2-BE-8). */
    disable2fa(code: string, password?: string): Observable<void> {
        return this.http.post<void>(`${this.apiUrl}/auth/2fa/disable`, { code, password }).pipe(catchError(this.handleError));
    }

    /** Confirm email ownership via the token from the verification email.
     *  The link doubles as the first login (S10-SEC-1): the response carries a
     *  session, which we store so the user lands in the app signed in. */
    verifyEmail(token: string): Observable<AuthResponse | null> {
        return this.http.post<AuthResponse | null>(`${this.apiUrl}/auth/verify-email`, { token }).pipe(
            tap(response => {
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                }
            }),
            catchError(this.handleError)
        );
    }

    /** Confirm email ownership via the in-app 6-digit code (primary UX; the
     *  emailed link is the fallback, handled by verifyEmail). Scoped to the
     *  account by email. On success the response carries a session, which we
     *  store so the user lands in the app signed in. */
    verifyEmailCode(email: string, code: string): Observable<AuthResponse> {
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/verify-code`, { email, code }).pipe(
            tap(response => {
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                }
            }),
            catchError(this.handleError)
        );
    }

    /** Re-send the verification email to the signed-in user (P2-BE-9). */
    resendVerification(): Observable<void> {
        return this.http.post<void>(`${this.apiUrl}/auth/resend-verification`, {}).pipe(catchError(this.handleError));
    }

    /** Pre-login resend (S10-SEC-1): by email, no session needed. Always 204
     *  whether the address exists or not — no enumeration signal to show. */
    resendVerificationByEmail(email: string): Observable<void> {
        return this.http.post<void>(`${this.apiUrl}/auth/verification/resend`, { email }).pipe(
            catchError(this.handleError)
        );
    }

    // ── Login history & session revocation ──────────────────────────────────
    getLoginHistory(): Observable<LoginEventEntry[]> {
        return this.http.get<LoginEventEntry[]>(`${this.apiUrl}/auth/login-history`).pipe(catchError(this.handleError));
    }

    /** Sign out every other device; swaps in the fresh token for this one. */
    logoutOtherDevices(): Observable<AuthResponse> {
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/logout-others`, {}).pipe(
            tap(res => { if (res.access_token) this.tokenService.setToken(res.access_token); }),
            catchError(this.handleError)
        );
    }

    /**
     * Request a phone OTP (an additional login method, email login stays intact).
     */
    requestOtp(phone: string): Observable<{ sent: boolean }> {
        return this.http.post<{ sent: boolean }>(`${this.apiUrl}/auth/otp/request`, { phone }).pipe(
            catchError(this.handleError)
        );
    }

    /**
     * Verify a phone OTP and log in (creates a phone-only account if new).
     */
    verifyOtp(phone: string, code: string): Observable<AuthResponse> {
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/otp/verify`, { phone, code }).pipe(
            tap(response => {
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                }
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Login with OAuth2 form data (alternative)
     */
    loginOAuth(email: string, password: string): Observable<AuthResponse> {
        const formData = new FormData();
        formData.append('username', email);
        formData.append('password', password);

        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/login`, formData).pipe(
            tap(response => {
                this.clearAllCaches();
                if (response.access_token) this.tokenService.setToken(response.access_token);
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Request a password-reset email. Backend always returns 200 with a
     * generic message to avoid leaking which emails are registered.
     */
    forgotPassword(email: string): Observable<{ message: string }> {
        return this.http.post<{ message: string }>(`${this.apiUrl}/auth/forgot-password`, { email }).pipe(
            catchError(this.handleError)
        );
    }

    /**
     * Confirm a password reset using the token from the email.
     */
    resetPassword(token: string, newPassword: string): Observable<void> {
        return this.http.post<void>(`${this.apiUrl}/auth/reset-password`, {
            token,
            new_password: newPassword,
        }).pipe(
            catchError(this.handleError)
        );
    }

    /**
     * Get current user info
     */
    getCurrentUser(): Observable<User> {
        return this.http.get<User>(`${this.apiUrl}/auth/me`).pipe(
            tap(user => {
                this.tokenService.setUser(user);
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Shared in-flight refresh. Concurrent callers (boot initializer, auth
     * guard, interceptor pre-flight + refresh-on-401) all await ONE
     * /auth/refresh round-trip instead of racing their own — this matters:
     * each round-trip to the backend is expensive, and the refresh rotates
     * the cookie, so parallel refreshes can invalidate each other.
     */
    private refreshInFlight$: Observable<string | null> | null = null;

    /**
     * Always hits /auth/refresh (single-flight). Use when the current access
     * token is known-bad (a 401 on an authed request).
     *
     * Verdict semantics (premium rule: NEVER log a user out on a hiccup):
     *   - emits the new token on success;
     *   - emits null ONLY when the server DEFINITIVELY rejected the session
     *     (401/403), the one case that justifies clearing it;
     *   - ERRORS on anything transient (timeout, network, 5xx, a deploy blip,
     *     a Render cold start): no verdict on the session, callers must keep
     *     it and let the UI show retryable error states instead.
     */
    forceRefresh(): Observable<string | null> {
        if (!this.refreshInFlight$) {
            this.refreshInFlight$ = this.refreshToken().pipe(
                // Fall back to any token a concurrent flow (login) set meanwhile.
                map(res => res?.access_token ?? this.tokenService.getToken()),
                catchError((err: unknown) => {
                    const status = err instanceof HttpErrorResponse ? err.status : 0;
                    if (status === 401 || status === 403) return of(null); // session is dead
                    return throwError(() => err); // transient: not a verdict
                }),
                finalize(() => { this.refreshInFlight$ = null; }),
                shareReplay(1),
            );
        }
        return this.refreshInFlight$;
    }

    /**
     * The current in-memory access token, or a shared cookie-based restore
     * when there is none yet (cold load / hard refresh). Never throws —
     * resolves to null when the device has no live session.
     */
    ensureSession(): Observable<string | null> {
        const token = this.tokenService.getToken();
        return token ? of(token) : this.forceRefresh();
    }

    /**
     * Refresh access token. Marked SKIP_AUTH so the interceptor doesn't try to
     * refresh-on-401 the refresh call itself (which would recurse forever).
     * Errors propagate as the raw HttpErrorResponse: forceRefresh() needs the
     * status code to tell "session dead" (401/403) from a transient failure.
     */
    refreshToken(): Observable<AuthResponse> {
        const context = new HttpContext().set(SKIP_AUTH, true);
        return this.http.post<AuthResponse>(`${this.apiUrl}/auth/refresh`, {}, { context }).pipe(
            tap(response => {
                if (response.access_token) this.tokenService.setToken(response.access_token);
            }),
        );
    }

    /**
     * Check OAuth provider status
     */
    getOAuthStatus(): Observable<OAuthStatus> {
        return this.http.get<OAuthStatus>(`${this.apiUrl}/auth/oauth/status`).pipe(
            catchError(() => of({ google_configured: false }))
        );
    }

    /**
     * URL that starts the Google OAuth flow on the backend. The backend
     * redirects to Google's consent screen, then back to
     * `/auth/callback?code=...` (a single-use 60s exchange code, never the
     * real token), handled by OAuthCallback via exchangeOAuthCode().
     *
     * Bind this to a plain `<a [href]>` rather than `(click)` + `window.location`, * an anchor lets the browser navigate synchronously, without racing Angular's
     * change detection, and supports right-click → "open in new tab".
     */
    get googleAuthUrl(): string {
        return `${this.apiUrl}/auth/google/login`;
    }

    /**
     * Swap the one-time OAuth code from the redirect URL for an access token.
     */
    exchangeOAuthCode(code: string): Observable<AuthResponse & { new_user?: boolean }> {
        return this.http.post<AuthResponse & { new_user?: boolean }>(
            `${this.apiUrl}/auth/oauth/exchange`, { code }
        ).pipe(
            tap(response => {
                if (response?.access_token) {
                    this.clearAllCaches();
                    this.tokenService.setToken(response.access_token);
                }
            }),
            catchError(this.handleError)
        );
    }

    /**
     * Logout, revoke this device's token server-side (fire-and-forget),
     * then clear local state and redirect. Without the server call the JWT
     * would stay valid until it expires even after "logging out".
     */
    logout(): void {
        if (this.tokenService.getToken()) {
            this.dropPushSubscription();
            this.http.post(`${this.apiUrl}/auth/logout`, {})
                .pipe(catchError(() => of(null)))
                .subscribe();
        }
        this.clearAllCaches();
        this.tokenService.clear();
        const currentLang = this.router.url.match(/^\/(fr|en)/)?.[1] || 'fr';
        this.router.navigate([`/${currentLang}/auth/login`]);
    }

    /**
     * The interactive sign-out behind every "Se déconnecter" button: the one
     * confirm surface (Revolut's "Log out from Revolut?" sheet) and then
     * {@link logout}. Forced sign-outs (a dead session, five PIN misses)
     * call {@link logout} directly and never ask. Resolves to whether the
     * user confirmed.
     */
    async logoutInteractive(): Promise<boolean> {
        const ok = await this.feedback.confirm({
            title: this.i18n.t('auth.logoutConfirm.title'),
            message: this.i18n.t('auth.logoutConfirm.message'),
            confirmLabel: this.i18n.t('auth.logoutConfirm.confirm'),
            icon: 'pi-sign-out',
            destructive: false,
        });
        if (ok) this.logout();
        return ok;
    }

    /**
     * A shared laptop kept receiving the previous user's pushes after logout:
     * the browser subscription outlived the session. Drop it on both sides,
     * server first while the bearer is still there (fire-and-forget, the
     * sender also prunes dead endpoints), then the browser's own.
     */
    private dropPushSubscription(): void {
        const sub = this.pushSub;
        if (!sub) return;
        this.pushSub = null;
        this.http.post(`${this.apiUrl}/notifications/push-subscription/delete`, { endpoint: sub.endpoint })
            .pipe(catchError(() => of(null)))
            .subscribe();
        this.swPush?.unsubscribe().catch(() => undefined);
    }

    /**
     * Check if user is authenticated
     */
    isAuthenticated(): boolean {
        return this.tokenService.isAuthenticated();
    }

    /**
     * Get current user from token service
     */
    get currentUser(): User | null {
        return this.tokenService.getUser();
    }

    /**
     * Initialize auth state (call on app startup)
     * Validates token and refreshes user data if needed
     */
    initAuth(): Observable<User | null> {
        if (!this.isAuthenticated()) {
            return of(null);
        }
        
        // If user data already exists, don't make unnecessary API call
        const existingUser = this.tokenService.getUser();
        if (existingUser) {
            return of(existingUser);
        }
        
        // Fetch user data, but don't clear token on failure
        // Let the interceptor handle 401 errors
        return this.getCurrentUser().pipe(
            catchError((error) => {
                // Only clear token if it's a 401 (unauthorized)
                // Other errors (network, 500, etc.) shouldn't clear the token
                if (error.status === 401) {
                    this.tokenService.clear();
                }
                // Return existing user or null, don't throw
                return of(existingUser || null);
            })
        );
    }

    private handleError(error: HttpErrorResponse): Observable<never> {
        let errorMessage = 'An error occurred';
        
        if (error.error instanceof ErrorEvent) {
            // Client-side error
            errorMessage = error.error.message;
        } else {
            // Server-side error
            if (error.error?.detail) {
                const detail = error.error.detail;
                if (typeof detail === 'string') {
                    errorMessage = detail;
                } else if (Array.isArray(detail) && detail.length) {
                    // FastAPI/Pydantic 422: detail is an array of field errors.
                    // JSON.stringify'ing it showed the user raw JSON and buried
                    // the actual message — which matters now that validators
                    // return something worth reading ("Did you mean gmail.com?").
                    const first = detail[0];
                    errorMessage = (typeof first?.msg === 'string' ? first.msg : JSON.stringify(detail))
                        // Pydantic prefixes custom ValueErrors with "Value error, ".
                        .replace(/^Value error,\s*/i, '');
                } else {
                    errorMessage = JSON.stringify(detail);
                }
            } else if (error.status === 401) {
                errorMessage = 'Invalid credentials';
            } else if (error.status === 400) {
                errorMessage = 'Bad request';
            } else if (error.status === 409) {
                errorMessage = 'Email already registered';
            } else if (error.status === 500) {
                errorMessage = 'Server error. Please try again later.';
            }
        }
        
        return throwError(() => new Error(errorMessage));
    }
}
