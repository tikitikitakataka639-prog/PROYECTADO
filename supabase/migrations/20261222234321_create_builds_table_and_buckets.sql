/*
# ModForge: builds table + storage buckets

1. Short description
   Single-tenant table storing one row per mod build (upload -> compile -> artifact), plus two private storage buckets for the uploaded ZIP and the resulting .jar.

2. New Tables
   - `builds`
     - `id` (uuid, primary key) — build identifier used in object paths and GitHub dispatch payloads.
     - `status` (text, not null, default 'pendiente') — one of: pendiente, subiendo, compilando, exitoso, fallido, error.
     - `mc_version` (text) — detected Minecraft version, e.g. '1.20.1'.
     - `loader` (text) — detected mod loader, e.g. 'forge'.
     - `java_version` (text) — Java required by the profile, e.g. '17'.
     - `root_prefix` (text) — folder inside the ZIP that contains the project root (empty string if none).
     - `log_text` (text) — real Gradle build log returned by the isolated builder.
     - `artifact_path` (text) — storage path of the distributable .jar, when the build succeeded.
     - `created_at`, `updated_at` (timestamptz).

3. Storage buckets (private, no public access)
   - `modforge-sources` — uploaded source ZIPs (uploads come from the browser via the anon key).
   - `modforge-artifacts` — distributable .jar files written by the backend (callback function).

4. Security
   - RLS enabled on `builds`.
   - Single-tenant, no sign-in: policies `TO anon, authenticated`, SELECT/INSERT/UPDATE allowed with `USING/WITH CHECK (true)` because the app is intentionally shared/public; DELETE denied.
   - Column-level UPDATE grant on `builds` for anon/authenticated: they may only set `status`, `log_text`, `mc_version`, `loader`, `java_version`, `root_prefix` — never `artifact_path` (artifact paths are set server-side by the callback edge function with service_role).
   - Storage policies:
     - `modforge-sources`: anon/authenticated may upload ONLY into `builds/<uuid>/` folders (insert), and may NOT read (downloads of sources are never needed client-side). Read of sources only by service_role.
     - `modforge-artifacts`: anon/authenticated may READ any object (needed to create signed download URLs) but NOT write (only the service_role callback writes .jar files).
   - Explicit grants: builds table to anon, authenticated, service_role (SELECT/INSERT and column-restricted UPDATE). NOTE: `service_role` bypasses RLS but NOT grants.
   - Bucket contents: sources are never readable by clients; artifacts are readable so the app can mint short-lived signed download URLs.

5. Notes
   - No `user_id`: the app has no accounts by requirement.
   - Object paths embed the build uuid so storage policies can scope uploads by folder.
*/
CREATE TABLE IF NOT EXISTS public.builds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente','subiendo','compilando','exitoso','fallido','error')),
  mc_version text,
  loader text,
  java_version text,
  root_prefix text,
  log_text text,
  artifact_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.builds ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON public.builds TO anon, authenticated, service_role;
REVOKE UPDATE ON public.builds FROM anon, authenticated;
GRANT UPDATE (status, log_text, mc_version, loader, java_version, root_prefix) ON public.builds TO anon, authenticated;

DROP POLICY IF EXISTS "builds_select_public" ON public.builds;
CREATE POLICY "builds_select_public" ON public.builds FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "builds_insert_public" ON public.builds;
CREATE POLICY "builds_insert_public" ON public.builds FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "builds_update_public" ON public.builds;
CREATE POLICY "builds_update_public" ON public.builds FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

-- Buckets (private)
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('modforge-sources', 'modforge-sources', false, 104857600)
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('modforge-artifacts', 'modforge-artifacts', false, 209715200)
ON CONFLICT (id) DO NOTHING;

-- Sources: clients may upload only into builds/<uuid>/ folders; never read them back.
DROP POLICY IF EXISTS "sources_insert_build_folder" ON storage.objects;
CREATE POLICY "sources_insert_build_folder" ON storage.objects FOR INSERT TO anon, authenticated
WITH CHECK (
  bucket_id = 'modforge-sources'
  AND (storage.foldername(name))[1] = 'builds'
  AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F-]{36}$'
);

-- Artifacts: clients may read (for signed URLs) but never write.
DROP POLICY IF EXISTS "artifacts_read_public" ON storage.objects;
CREATE POLICY "artifacts_read_public" ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id = 'modforge-artifacts');
