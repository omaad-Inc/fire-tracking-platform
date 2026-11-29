import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { of } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { FeedbackService } from '../ui/feedback.service';

/** Logout: the one confirm surface in front of every "Se déconnecter"
 *  button, and the browser push subscription dropped with the session. */
describe('AuthService logout', () => {
    let auth: AuthService;
    let http: HttpTestingController;
    let tokens: TokenService;
    let feedback: FeedbackService;
    let router: Router;
    let unsubscribed: number;
    const endpoint = 'https://push.example/sub/abc';

    beforeEach(() => {
        unsubscribed = 0;
        const swPush = {
            isEnabled: true,
            subscription: of({ endpoint } as PushSubscription),
            unsubscribe: () => { unsubscribed++; return Promise.resolve(); },
        };
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                provideRouter([]),
                { provide: SwPush, useValue: swPush },
            ],
        });
        auth = TestBed.inject(AuthService);
        http = TestBed.inject(HttpTestingController);
        tokens = TestBed.inject(TokenService);
        feedback = TestBed.inject(FeedbackService);
        router = TestBed.inject(Router);
        spyOn(router, 'navigate').and.resolveTo(true);
        tokens.setToken('access-token');
    });

    afterEach(() => {
        http.verify();
        tokens.clear();
    });

    it('declining the confirm keeps the session untouched', async () => {
        const pending = auth.logoutInteractive();
        expect(feedback.confirmOpen()).toBeTrue();
        feedback.settleConfirm(false);
        expect(await pending).toBeFalse();
        expect(tokens.getToken()).toBe('access-token');
        http.expectNone(`${environment.apiUrl}/auth/logout`);
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('accepting drops the push subscription on both sides, then the session', async () => {
        const pending = auth.logoutInteractive();
        feedback.settleConfirm(true);
        expect(await pending).toBeTrue();

        const drop = http.expectOne(`${environment.apiUrl}/notifications/push-subscription/delete`);
        expect(drop.request.body).toEqual({ endpoint });
        drop.flush(null);
        http.expectOne(`${environment.apiUrl}/auth/logout`).flush(null);
        expect(unsubscribed).toBe(1);
        expect(tokens.getToken()).toBeNull();
        expect(router.navigate).toHaveBeenCalledWith(['/fr/auth/login']);
    });

    it('a second logout has nothing left to drop', () => {
        auth.logout();
        http.expectOne(`${environment.apiUrl}/notifications/push-subscription/delete`).flush(null);
        http.expectOne(`${environment.apiUrl}/auth/logout`).flush(null);
        // Token gone: a forced logout right after sends nothing at all.
        auth.logout();
        http.expectNone(`${environment.apiUrl}/notifications/push-subscription/delete`);
        expect(unsubscribed).toBe(1);
    });
});
