# GitHub setup (one time, repo admin)

Do this after the first CI run on `main` has finished, so GitHub knows the check names `checks` and `secrets-scan`.

## 1. Protect `main`

1. Open the repo on GitHub → **Settings** → **Rules** → **Rulesets** → **New ruleset** → **New branch ruleset**.
2. **Ruleset name:** `main`. **Enforcement status:** Active.
3. **Target branches** → **Add target** → **Include default branch** (`main`).
4. Under **Branch rules**, tick:
   - **Restrict deletions**
   - **Require a pull request before merging**
     - Required approvals: `0` while you work alone (raise it to `1` when a second developer joins)
     - Tick **Dismiss stale pull request approvals when new commits are pushed**
   - **Require status checks to pass**
     - Tick **Require branches to be up to date before merging**
     - **Add checks** → type `checks` → select it; type `secrets-scan` → select it
   - **Block force pushes**
5. Leave **Bypass list** empty (not even admins can push straight to `main`).
6. Click **Create**.

Check from the terminal:

```bash
gh api repos/:owner/:repo/rulesets --jq '.[] | {name, enforcement}'
gh api repos/:owner/:repo/rules/branches/main --jq '.[].type'
# expect: deletion, pull_request, required_status_checks, non_fast_forward
```

> After this, changes reach `main` only through pull requests. Until then (Batches 1–5A) commits were pushed straight to `main`, as agreed.

## 2. Security

**Settings** → **Advanced Security** (called **Code security** on some accounts):

1. **Dependency graph:** Enable.
2. **Dependabot alerts:** Enable.
3. **Dependabot security updates:** Enable.
4. **Secret scanning:** Enable. Also enable **Push protection** (blocks pushes that contain a known key format).

Dependabot version updates are configured in `.github/dependabot.yml` (weekly; minor and patch grouped; majors one PR each).

Check:

```bash
gh api repos/:owner/:repo --jq '.security_and_analysis'
```

## 3. Environments (used by `.github/workflows/deploy.yml`)

**Settings** → **Environments**:

1. **New environment** `staging`. No protection rules.
2. **New environment** `production`:
   - Tick **Required reviewers** → add yourself.
   - **Deployment branches and tags** → **Selected branches and tags** → add `main` and the tag pattern `v*`.

The secrets for each environment are listed in `docs/runbooks/deploy-and-rollback.md`.

## 4. Check that it works

- Open a test pull request: both checks `checks` and `secrets-scan` run and turn green.
- Push a commit with a lint error to that pull request: `checks` turns red and **Merge** is blocked.
