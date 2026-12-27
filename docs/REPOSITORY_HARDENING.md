# Repository hardening

## Main branch ruleset

Apply a repository ruleset targeting `refs/heads/main` with these settings:

- Require pull requests before merging.
- Require the three CI checks:
  - `Lint, typecheck, test & build`
  - `Dependency audit`
  - `PostgreSQL migrations & OAuth contention`
- Require the branch to be up to date before merging.
- Block force pushes and branch deletion.
- Do not require a fixed number of approvals; this repository may be maintained by one contributor.

The GitHub connection used while preparing this PR can inspect repository settings but cannot write branch rulesets or the repository's auto-delete setting. These settings must be applied in GitHub repository Settings by an account with admin access.

## Delete head branches after merge

Enable **Automatically delete head branches** in repository Settings → General → Pull Requests.

## Generated branch cleanup

Use Actions → Repo cleanup → Run workflow:

1. Keep `dry_run=true` and `min_age_days=30`.
2. Review every branch listed as eligible.
3. The workflow skips protected branches, branches with open PRs, and branches whose latest commit is newer than the configured age.
4. Only after reviewing the dry-run output, run again with `dry_run=false`.

The cleanup workflow no longer closes pull requests. It only considers generated branches matching its explicit name pattern.
