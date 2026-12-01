-- Xero tracking categories captured per line, as JSON {"Category":"Option"}
-- (a line can carry at most two categories in Xero). NULL = untracked.
ALTER TABLE cost_lines ADD COLUMN tracking TEXT;
ALTER TABLE revenue_lines ADD COLUMN tracking TEXT;
