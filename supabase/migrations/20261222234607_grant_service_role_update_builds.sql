/*
# Grant service_role full UPDATE on builds

1. Plain-English explanation
   Two edge functions (create-build and build-callback) run with the service_role key and need to update build rows: create-build sets status/detection fields when dispatching the isolated GitHub Actions build, and build-callback writes the final status, the real build log and the artifact path.
   The earlier migration granted UPDATE to anon/authenticated only on user-editable columns. service_role bypasses RLS but NOT column grants, so it needs its own table-level UPDATE grant.

2. Security changes
   - `GRANT UPDATE ON public.builds TO service_role` (backend only; anon/authenticated keep their column-restricted grant).
*/
GRANT UPDATE ON public.builds TO service_role;
