import type { Page } from '@playwright/test';
import type { FakeUser, NetworkHarness } from './harness';
import { SUPABASE_AUTH_STORAGE_KEY, isApiUrl } from './hosts';
import { json } from './stubs';
import { seedLocalStorage } from './learner';

/**
 * Helpers for the ClearPass 2.0 (M1) specs: a synthetic signed-in learner on
 * top of the shared network harness (./harness, ./stubs). Nothing here ever
 * reaches a real backend: the harness stubs every Supabase and API request,
 * whether the export uses production or a local stack (see ./hosts), and
 * aborts anything else. All data is made up.
 *
 *  - stubBackend() configures what the stubbed Supabase / API return.
 *  - seed() writes a synthetic session (under the storage key supabase-js
 *    derives from the configured Supabase URL) and synthetic local progress
 *    into localStorage before the app loads.
 */

export const USER: FakeUser = {
  id: '00000000-0000-4000-8000-000000000e2e',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'synthetic-learner@example.invalid',
  app_metadata: { provider: 'email' },
  user_metadata: { username: 'Synthetic' },
  created_at: '2026-01-01T00:00:00Z',
};

export const PROGRESS = {
  // Under the 30-question mock-ready mark, so Home recommends the weakest topic.
  totalQuestionsAnswered: 25,
  totalCorrect: 18,
  studyStreakDays: 0,
  lastStudyDate: null,
  topicScores: { Alertness: 85, Attitude: 78, MotorwayRules: 41, VehicleLoading: 60 },
  mockTestHistory: [],
  hazardPerceptionHistory: [],
};

export const PIP_REPLY = 'Synthetic Pip reply.';

export interface StubOptions {
  /** Fields merged into the user_progress.progress row the app reads (e.g. entitlement). */
  cloudProgress?: Record<string, unknown> | null;
  /** Records each /api/explain request body (the existing tutor endpoint). */
  explainRequests?: unknown[];
}

/** Serve the synthetic learner from the stubbed Supabase and API. */
export function stubBackend(network: NetworkHarness, opts: StubOptions = {}): void {
  network.assertStubbedBackend('stubBackend');
  network.authUser = USER;
  network.db.profiles = [{ id: USER.id, account_type: 'learner', username: 'Synthetic' }];
  if (opts.cloudProgress) {
    network.db.user_progress = [{ id: USER.id, progress: { ...PROGRESS, ...opts.cloudProgress } }];
  }
  network.pipReply = PIP_REPLY;
  const explain = opts.explainRequests;
  if (explain) {
    network.stub({
      name: 'explain-recorder',
      match: (url, request) => isApiUrl(url) && url.pathname === '/api/explain' && request.method() === 'POST',
      handle: async (route, { request, harness }) => {
        explain.push(request.postDataJSON());
        await json(route, 200, { content: [{ type: 'text', text: harness.pipReply }] });
      },
    });
  }
}

/** Synthetic session + onboarding flag + local progress, written before the app boots. */
export async function seed(
  page: Page,
  network: NetworkHarness,
  opts: { progress?: Record<string, unknown>; extra?: Record<string, string> } = {},
): Promise<void> {
  network.assertStubbedBackend('seed (synthetic session)');
  // The stubbed /auth/v1/user must agree with the seeded session.
  network.authUser = USER;
  const session = {
    access_token: 'synthetic-access-token',
    refresh_token: 'synthetic-refresh-token',
    token_type: 'bearer',
    expires_in: 3600 * 24 * 365,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 365,
    user: USER,
  };
  await seedLocalStorage(page, {
    [SUPABASE_AUTH_STORAGE_KEY]: JSON.stringify(session),
    '@clearpass/hasSeenOnboarding': 'true',
    // The one-time analytics prompt is out of the way unless a spec asks for it (opts.extra can override).
    '@clearpass/analytics_prompted': '1',
    '@clearpass/user_progress': JSON.stringify({ ...PROGRESS, ...(opts.progress ?? {}) }),
    ...(opts.extra ?? {}),
  });
}

/** A fresh device queues the existing celebration modals: dismiss them. */
export async function dismissCelebrations(page: Page): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const btn = page.getByText('Continue', { exact: true }).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    await btn.click();
    await page.waitForTimeout(500);
  }
}
