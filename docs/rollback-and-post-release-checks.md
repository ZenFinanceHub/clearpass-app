# Rollback and post-release checks

Short runbook for the ClearPass 2.0 release. It wraps mechanisms that already exist; it adds no tooling.
Production only ever moves through the **Release to production** workflow and the owner's approval.

## After every production release: owner-operated customer journeys (about 10 minutes)
No service-role or production database credential is needed or used. Use the dedicated regression account (never a real customer account).
1. **Web learner app:** sign in; Home loads with no error card; start a practice question and answer it; open the Leaderboard; open the subscription screen and leave it **without** purchasing.
2. **Instructor web:** sign in with an instructor test account; the dashboard loads; the linked-learners list renders.
3. **Phone app (OTA/store build):** cold start; sign-in or existing session reaches Home; practice answer saves; Progress opens.
   A read-only physical-device regression run on the test tablet covers the same ground if one is available.
4. **Deployments:** all four production deployments (three Vercel projects and Railway) show success for the released commit.
5. **Crash reporting:** Sentry shows no new crash or `missing_api_key` spike for the new release.
**Any failed journey = stop, do not promote further (no `ui_v2` flip), decide rollback below.**

## Rolling back
| What | How |
|---|---|
| **Web and server (normal)** | PR on `main` that reverts the bad change; merge when CI passes; run **Release to production** in `release` mode on the revert's merge commit. A rollback is just another approved fast-forward release. `production` is never reset or force-pushed. |
| **Web and server (emergency)** | First restore service on the platforms (no GitHub needed): Vercel project, Deployments, previous Production deployment, **Instant Rollback** (later **Undo Rollback**, or Vercel stops auto-promoting). Railway `clearpass-app`, Deployments, previous successful deployment, **Redeploy**. Then do the normal revert release so `production` matches what is serving. |
| **Phone app, OTA** | Re-publish the last known-good commit with the same guarded script (`npm run ota:production -- "rollback to <commit>"` from a checkout of that commit). Never run `eas update` directly. Clients pick it up on next launch. `ui_v2` is a build-time flag and is **never** on in production until the deliberate Phase 7 change, so rolling back the OTA also removes `ui_v2`. |
| **Phone app, store build** | Cannot be recalled instantly. Ship an OTA that disables the faulty path if possible; otherwise submit a fix build. |
| **Database** | Migrations are forward-only. Do **not** reverse a migration by hand. Fix forward with a reviewed owner batch (restrict-only if it is a security issue). Before launch the owner confirms in the Supabase dashboard what backup or point-in-time recovery the production project has. |

## Who does what
The owner approves each production release and any rollback release. Claude Code prepares the revert PR and, for an OTA rollback, the exact command; the owner approves the publish.
