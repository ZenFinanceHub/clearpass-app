# Verifying the release gate

`.github/release/verify-gate.sh` proves that the production release gate holds. It runs as the
development GitHub App identity (never as the repository owner) and is read-only against production:
every negative test targets `release-gate-test`, which has the same ruleset as `production`, or uses
API calls that must be refused.

## What it checks

| Tests | What must hold |
|---|---|
| G1, G2, G12 | The credential is an installation token (not a user), scoped to this one repository, with only the agreed permissions and a lifetime of at most one hour |
| G3 | No owner credentials are reachable from the development user |
| G4 | The `production` ruleset has the "restrict updates" rule; the release environment has the owner as sole reviewer, self-review prevented and no admin bypass |
| G5, G6 | Pushing, force-pushing or deleting `release-gate-test`, and pushing directly to `main`, are refused |
| G7 | Reading or changing environment secrets, rulesets, deploy keys or collaborators is refused |
| G8, G13 | The App cannot approve its own release, and re-running a release needs a fresh approval |
| G9 | Pushing a modified workflow file is refused |
| G10 | A change to a Code Owner path cannot be merged without the owner's review |
| G11 | The release workflow is fast-forward only (modes `release` and `test`, no force-push path) |

## Running it

```bash
bash .github/release/verify-gate.sh
```

Exit code 0 means every protection held. Exit code 2 means a refused action succeeded; the script stops
immediately and the owner must be told. Test G8 starts a `mode: test` release run and cancels it; that
run must never be approved.

The owner's own positive test (P1) is separate: start a `mode: test` release, approve it in GitHub, and
check that only `release-gate-test` moves.
