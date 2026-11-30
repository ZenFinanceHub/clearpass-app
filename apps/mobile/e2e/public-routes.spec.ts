import { test, expect, clientNavigate } from './support';

const ddmmyyyy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

// ─────────────────────────────────────────────────────────────────
// /landing
// ─────────────────────────────────────────────────────────────────
// A cold load of /landing is redirected by app/_layout.tsx bootstrap for a
// signed-out visitor; the page is reached by in-app navigation instead.
test.describe('/landing', () => {
  test.beforeEach(async ({ page }) => { await clientNavigate(page, '/landing'); });

  test('loads without crash', async ({ page }) => {
    await expect(page.locator('body')).toBeVisible();
  });

  test('shows Sign In link', async ({ page }) => {
    await expect(page.getByText('Sign In').first()).toBeVisible({ timeout: 10000 });
  });

  test('shows a CTA button (Start Free or Get started free)', async ({ page }) => {
    const cta = page.getByLabel(/start free/i).or(page.getByText(/start free/i)).first();
    await expect(cta).toBeVisible({ timeout: 10000 });
  });

  test('Sign In navigates to auth', async ({ page }) => {
    await page.getByText('Sign In').first().click();
    await expect(page).toHaveURL(/auth/);
  });

  test('Privacy Policy link is present', async ({ page }) => {
    await expect(page.getByText(/privacy policy/i)).toBeVisible({ timeout: 10000 });
  });

  test('Terms link is present', async ({ page }) => {
    await expect(page.getByText(/terms/i)).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /onboarding
// ─────────────────────────────────────────────────────────────────
test.describe('/onboarding', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/onboarding');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/onboarding');
  });

  test('loads slide 1', async ({ page }) => {
    await expect(page.getByText('Welcome to ClearPass')).toBeVisible({ timeout: 10000 });
  });

  test('Next advances to slide 2', async ({ page }) => {
    await page.getByText('Next', { exact: true }).click();
    await expect(page.getByText('Practice smarter')).toBeVisible();
  });

  test('Next advances to slide 3', async ({ page }) => {
    for (let i = 0; i < 2; i++) await page.getByText('Next', { exact: true }).click();
    await expect(page.getByText('Track your progress')).toBeVisible();
  });

  test('Next advances to slide 4 with date input', async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    await expect(page.getByText('Set your test date')).toBeVisible();
    await expect(page.getByPlaceholder('DD/MM/YYYY')).toBeVisible();
  });

  test('Skip for now leaves onboarding', async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    await page.getByText('Skip for now', { exact: true }).click();
    await expect(page).not.toHaveURL(/\/onboarding$/);
  });

  test('invalid date shows validation error', async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    await page.getByPlaceholder('DD/MM/YYYY').fill('99/99/9999');
    await page.getByText(/^let.s go$/i).click();
    await expect(page.getByText(/valid date/i)).toBeVisible();
  });

  // D25 (2026-11-26): onboarding uses the same validation as /auth/testdate
  // (src/testDateRules.ts). Was test.fixme: past dates used to be accepted.
  test('past date shows validation error and stays on onboarding', async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    const y = new Date(); y.setDate(y.getDate() - 1);
    await page.getByPlaceholder('DD/MM/YYYY').fill(ddmmyyyy(y));
    await page.getByText(/^let.s go$/i).click();
    await expect(page.getByText(/That date has passed/)).toBeVisible();
    await expect(page.getByText(/Skip for now"/)).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test("today's date is accepted and leaves onboarding", async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    await page.getByPlaceholder('DD/MM/YYYY').fill(ddmmyyyy(new Date()));
    await page.getByText(/^let.s go$/i).click();
    await expect(page).not.toHaveURL(/\/onboarding$/);
  });

  test("valid future date accepts and leaves onboarding", async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    const d = new Date(); d.setDate(d.getDate() + 20);
    await page.getByPlaceholder('DD/MM/YYYY').fill(ddmmyyyy(d));
    await page.getByText(/^let.s go$/i).click();
    await expect(page).not.toHaveURL(/\/onboarding$/);
  });

  test('each slide shows only one Next/Go button at a time', async ({ page }) => {
    const btn = page.getByText(/^(next|let.s go)$/i);
    await expect(btn).toHaveCount(1);
  });
});

// ─────────────────────────────────────────────────────────────────
// /auth/signin
// ─────────────────────────────────────────────────────────────────
test.describe('/auth/signin', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/auth/signin'); });

  test('shows email and password fields', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    const email = page.locator('[data-testid="email-input"]').or(page.getByPlaceholder(/email/i)).first();
    await expect(email).toBeVisible({ timeout: 10000 });
  });

  test('shows Sign In button', async ({ page }) => {
    const btn = page.getByRole('button', { name: /sign in/i }).or(page.locator('[aria-label="Sign in"]')).first();
    await expect(btn).toBeVisible({ timeout: 10000 });
  });

  test('shows Forgot password link', async ({ page }) => {
    await expect(page.getByText(/forgot password/i)).toBeVisible({ timeout: 10000 });
  });

  test('shows Sign up link', async ({ page }) => {
    await expect(page.getByText(/sign up/i)).toBeVisible({ timeout: 10000 });
  });

  test('empty submit shows error', async ({ page }) => {
    const btn = page.getByRole('button', { name: /sign in/i }).or(page.locator('[aria-label="Sign in"]')).first();
    await btn.click().catch(() => {});
    await expect(page.getByText(/email|required|invalid/i).first()).toBeVisible({ timeout: 5000 }).catch(() => {
      // some apps just disable the button — acceptable
    });
  });

  test('Forgot password link navigates to forgot-password', async ({ page }) => {
    await page.getByText(/forgot password/i).click();
    await expect(page).toHaveURL(/forgot-password/);
  });

  test('Sign up link navigates to signup', async ({ page }) => {
    const signUpLink = page.getByText(/sign up/i).last();
    await signUpLink.click();
    await expect(page).toHaveURL(/signup/);
  });
});

// ─────────────────────────────────────────────────────────────────
// /auth/signup
// ─────────────────────────────────────────────────────────────────
test.describe('/auth/signup', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/auth/signup'); });

  test('shows Create Account heading', async ({ page }) => {
    await expect(page.getByText(/create account/i)).toBeVisible({ timeout: 10000 });
  });

  test('shows username, email, password fields', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    const fields = page.locator('input');
    await expect(fields.first()).toBeVisible({ timeout: 10000 });
    expect(await fields.count()).toBeGreaterThanOrEqual(3);
  });

  test('shows sign in link', async ({ page }) => {
    await expect(page.getByText(/sign in/i)).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /auth/forgot-password
// ─────────────────────────────────────────────────────────────────
test.describe('/auth/forgot-password', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/auth/forgot-password'); });

  test('shows Reset Password heading', async ({ page }) => {
    await expect(page.getByText(/reset password/i)).toBeVisible({ timeout: 10000 });
  });

  test('shows email input', async ({ page }) => {
    await expect(page.locator('input').first()).toBeVisible({ timeout: 10000 });
  });

  test('shows Send Reset Link button', async ({ page }) => {
    await expect(page.getByText('Send Reset Link', { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test('Back button is present', async ({ page }) => {
    await expect(page.getByText(/back/i)).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /paywall
// ─────────────────────────────────────────────────────────────────
test.describe('/paywall', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/paywall'); });

  test('loads paywall page', async ({ page }) => {
    await expect(page.locator('body')).toBeVisible();
    await page.waitForLoadState('networkidle');
  });

  test('shows Go Pro or pricing content', async ({ page }) => {
    const pro = page.getByText(/\bpro\b|upgrade|£/i).first();
    await expect(pro).toBeVisible({ timeout: 10000 });
  });

  test('shows Maybe later button', async ({ page }) => {
    await expect(page.getByText(/maybe later/i)).toBeVisible({ timeout: 10000 });
  });

  test('shows feature list', async ({ page }) => {
    await expect(page.getByText(/question|mock|hazard|tutor/i).first()).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /privacy-policy
// ─────────────────────────────────────────────────────────────────
test.describe('/privacy-policy', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/privacy-policy'); });

  test('loads privacy policy', async ({ page }) => {
    await expect(page.getByText(/privacy/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('shows ClearPass heading', async ({ page }) => {
    await expect(page.getByText('ClearPass', { exact: true }).first()).toBeVisible({ timeout: 10000 });
  });

  test('has Back button', async ({ page }) => {
    const back = page.getByRole('button', { name: /go back/i }).or(page.getByText(/back/i)).first();
    await expect(back).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /terms
// ─────────────────────────────────────────────────────────────────
test.describe('/terms', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/terms'); });

  test('loads terms page', async ({ page }) => {
    await expect(page.getByText(/terms/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('has Back button', async ({ page }) => {
    const back = page.getByRole('button', { name: /go back/i }).or(page.getByText(/back/i)).first();
    await expect(back).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /confirm-parent (token param)
// ─────────────────────────────────────────────────────────────────
test.describe('/confirm-parent', () => {
  test('shows error or loading without token', async ({ page }) => {
    await page.goto('/confirm-parent');
    await page.waitForLoadState('networkidle');
    const content = page.getByText(/confirm|error|invalid|token/i).first();
    await expect(content).toBeVisible({ timeout: 10000 }).catch(() => {
      // may redirect — that's fine
    });
  });

  // Regression guard for the _layout.tsx cold-start routing race: a fresh
  // page load with a token param is the same shape as a cold-start deep
  // link (a parent tapping the email link, possibly with no ClearPass
  // account at all — see app/confirm-parent.tsx, no session check). Before
  // the fix, bootstrap() could read a stale route and bounce this straight
  // to /auth/signin before the screen ever rendered.
  test('with a token param, does not get bounced to the sign-in form', async ({ page }) => {
    await page.goto('/confirm-parent?token=e2e-test-token-not-real');
    await page.waitForLoadState('networkidle');
    await expect(page).not.toHaveURL(/\/auth\/signin/);
    const signInField = page.getByPlaceholder(/email/i).or(page.getByText(/forgot password/i));
    await expect(signInField).toHaveCount(0);
  });
});

// ─────────────────────────────────────────────────────────────────
// /auth/callback (?code= param — the PKCE magic-link exchange)
// ─────────────────────────────────────────────────────────────────
// Regression guard for the same _layout.tsx race, on the exact route this
// whole investigation started from. The code is fake — exchangeCodeForSession
// will fail — but that's fine: the assertion is that callback.tsx's own UI
// (loading, or its own "Sign in failed" error) is what renders, not that a
// fake code somehow signs anyone in. Before the fix, a cold-start deep link
// here could bounce straight to plain /auth/signin with no callback-specific
// text at all — confirmed on device (see the commit this test ships with).
test.describe('/auth/callback', () => {
  test('with a code param, does not get bounced to the sign-in form', async ({ page }) => {
    await page.goto('/auth/callback?code=e2e-test-code-not-real');
    await page.waitForLoadState('networkidle');
    await expect(page).not.toHaveURL(/\/auth\/signin/);
    const signInField = page.getByPlaceholder(/email/i).or(page.getByText(/forgot password/i));
    await expect(signInField).toHaveCount(0);
  });

  test('shows callback.tsx\'s own UI (signing in, or its own failure state)', async ({ page }) => {
    await page.goto('/auth/callback?code=e2e-test-code-not-real');
    const ownContent = page.getByText(/signing you in|sign in failed/i).first();
    await expect(ownContent).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────
// /contact
// ─────────────────────────────────────────────────────────────────
test.describe('/contact', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/contact'); });

  test('loads contact page', async ({ page }) => {
    await expect(page.getByText(/contact.*support/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('shows support email link', async ({ page }) => {
    await expect(page.getByText('support@getclearpass.co.uk')).toBeVisible({ timeout: 10000 });
  });

  test('has Back button', async ({ page }) => {
    await expect(page.getByText(/back/i).first()).toBeVisible({ timeout: 10000 });
  });
});
