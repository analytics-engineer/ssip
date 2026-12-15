-- Value of the cell at the time of a comment on it, as in SAC: the saved value (SUM(amount)) of
-- the comment's category, set by the server. NULL for a comment on a row and for older comments.
ALTER TABLE planning.plan_comment ADD COLUMN IF NOT EXISTS value numeric(14, 2);
