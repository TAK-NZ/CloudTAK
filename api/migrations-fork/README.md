# TAK-NZ database migrations

Schema changes that only the fork has. They are kept apart from `../migrations/`, which is upstream's journal and is
merged from `vendor/upstream` on every sync.

- Run by `api/common/config.ts` right after upstream's migrations, in the stateful tier only.
- Tracked in `drizzle.__drizzle_migrations_fork`, so the numbering and the `when` timestamps are independent of upstream's.
  A sync can never skip one of ours or one of theirs because of the other.
- Written by hand. Do not run `drizzle-kit generate` for a fork change: upstream's snapshots in `../migrations/meta/` do not
  know our tables, so it would generate SQL for them again. Add the table or column to `api/common/schema.ts` and write the SQL here.
- Every statement must be safe to run twice (`IF NOT EXISTS`). An environment that already had a change under upstream's journal
  has no row for it in the fork table and runs it again once.
- To add one: the next `NNNN_name.sql` file, and an entry in `meta/_journal.json` with the next `idx` and a `when` above the last one.
- Audit an environment: `MIGRATIONS_JOURNAL=api/migrations-fork/meta/_journal.json MIGRATIONS_TABLE=__drizzle_migrations_fork node scripts/check-migrations.mjs`
