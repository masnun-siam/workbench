-- Runs launched from the PR Review page are tied to their pull request, so the page can list
-- a PR's agent runs and badge PRs with an active run.
ALTER TABLE runs ADD COLUMN pr_number INTEGER;
CREATE INDEX IF NOT EXISTS idx_runs_repo_pr ON runs (github_repo, pr_number);
