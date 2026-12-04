# 0054: A default "round-table" on a fresh install

Date: 2026-12-04. Status: accepted.

A fresh install opened to an empty Tables list. The first person to sign in now gets a table called `round-table` with an empty local repo (`git init`, no remote), so they can chat and try an AI at once.

- Seeded by the production entry only (`buildApp(..., { defaultTable: true })`), on the first signed-in request, when no table exists (archived ones count).
- The settings key `defaultTableSeeded` makes it happen once per install. Deleting or archiving the table does not bring it back.
- Dev server and tests don't seed, so their fixtures stay empty.
