import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FilePlus2,
  Hammer,
  Loader2,
  RefreshCw,
  Terminal,
  Upload,
  XCircle,
} from "lucide-react";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
);

type Status =
  | "pendiente"
  | "subiendo"
  | "compilando"
  | "exitoso"
  | "fallido"
  | "error";

interface Build {
  id: string;
  status: Status;
  mc_version: string | null;
  loader: string | null;
  java_version: string | null;
  root_prefix: string | null;
  log_text: string | null;
  artifact_path: string | null;
  created_at: string;
}

const STATUS_LABEL: Record<Status, string> = {
  pendiente: "Pendiente",
  subiendo: "Subiendo",
  compilando: "Compilando",
  exitoso: "Exitoso",
  fallido: "Fallido",
  error: "Error",
};

function StatusBadge({ status }: { status: Status }) {
  const styles: Record<Status, string> = {
    pendiente: "bg-neutral-200 text-neutral-700",
    subiendo: "bg-blue-100 text-blue-700",
    compilando: "bg-amber-100 text-amber-800",
    exitoso: "bg-emerald-100 text-emerald-700",
    fallido: "bg-red-100 text-red-700",
    error: "bg-red-100 text-red-700",
  };
  const icons: Record<Status, React.ReactNode> = {
    pendiente: <FileArchive className="w-3.5 h-3.5" />,
    subiendo: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
    compilando: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
    exitoso: <CheckCircle2 className="w-3.5 h-3.5" />,
    fallido: <XCircle className="w-3.5 h-3.5" />,
    error: <AlertTriangle className="w-3.5 h-3.5" />,
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${styles[status]}`}
    >
      {icons[status]}
      {STATUS_LABEL[status]}
    </span>
  );
}

export default function App() {
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [depFiles, setDepFiles] = useState<File[]>([]);
  const [build, setBuild] = useState<Build | null>(null);
  const [phase, setPhase] = useState<"idle" | "uploading" | "dispatching" | "building">("idle");
  const [localError, setLocalError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const fetchBuild = useCallback(
    async (id: string) => {
      const { data, error } = await supabase
        .from("builds")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error || !data) return;
      setBuild(data as Build);
      if (data.status === "exitoso" || data.status === "fallido" || data.status === "error") {
        setPhase("idle");
        stopPolling();
      }
    },
    [stopPolling],
  );

  useEffect(() => stopPolling, [stopPolling]);

  const startPolling = useCallback(
    (id: string) => {
      stopPolling();
      pollRef.current = window.setInterval(() => void fetchBuild(id), 5000);
    },
    [fetchBuild, stopPolling],
  );

  async function handleCompile() {
    if (!zipFile) return;
    setLocalError(null);
    setPhase("uploading");

    const { data: created, error: createErr } = await supabase
      .from("builds")
      .insert({ status: "subiendo" })
      .select()
      .maybeSingle();
    if (createErr || !created) {
      setLocalError("No se pudo iniciar la compilación. Inténtalo de nuevo.");
      setPhase("idle");
      return;
    }
    const buildId = created.id as string;

    const path = `builds/${buildId}/source.zip`;
    const { error: upErr } = await supabase.storage
      .from("modforge-sources")
      .upload(path, zipFile, { contentType: "application/zip" });
    if (upErr) {
      setLocalError(
        upErr.message.includes("size")
          ? "El ZIP supera el límite de 100 MB."
          : "No se pudo subir el ZIP. Inténtalo de nuevo.",
      );
      setPhase("idle");
      return;
    }

    for (const dep of depFiles) {
      const depPath = `builds/${buildId}/deps/${dep.name}`;
      const { error: depErr } = await supabase.storage
        .from("modforge-sources")
        .upload(depPath, dep, { contentType: "application/java-archive" });
      if (depErr) {
        setLocalError(`No se pudo subir la dependencia ${dep.name}.`);
        setPhase("idle");
        return;
      }
    }

    setPhase("dispatching");
    setBuild({ ...(created as Build), status: "compilando" });
    startPolling(buildId);

    const fnUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/modforge-create-build`;
    const { data: session } = await supabase.auth.getSession();
    const token =
      session.session?.access_token ?? import.meta.env.VITE_SUPABASE_ANON_KEY;

    let resp: Response;
    try {
      resp = await fetch(fnUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ buildId }),
      });
    } catch {
      setLocalError("No se pudo contactar con el servidor de compilación.");
      setPhase("idle");
      stopPolling();
      return;
    }

    const body = (await resp.json().catch(() => null)) as { error?: string } | null;
    if (!resp.ok || !body || body.error) {
      setLocalError(body?.error ?? `Error del servidor (${resp.status}).`);
      setPhase("idle");
      stopPolling();
      void fetchBuild(buildId);
    }
  }

  function reset() {
    stopPolling();
    setBuild(null);
    setZipFile(null);
    setDepFiles([]);
    setLocalError(null);
    setPhase("idle");
  }

  const busy = phase !== "idle";
  const hasArtifact = build?.artifact_path != null;
  const showLog =
    build?.log_text != null ||
    build?.status === "compilando" ||
    build?.status === "fallido" ||
    build?.status === "error";

  async function downloadArtifact() {
    if (!build?.artifact_path) return;
    const { data, error } = await supabase.storage
      .from("modforge-artifacts")
      .createSignedUrl(build.artifact_path, 300);
    if (error || !data) {
      setLocalError("No se pudo generar el enlace de descarga.");
      return;
    }
    window.open(data.signedUrl, "_blank");
  }

  return (
    <div className="min-h-screen bg-neutral-100 text-neutral-900">
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto max-w-3xl px-6 py-5 flex items-center gap-3">
          <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-neutral-900">
            <Hammer className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">ModForge</h1>
            <p className="text-sm text-neutral-500">
              Compila ZIPs de mods de Minecraft en .jar instalables
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-8 space-y-6">
        {build && (build.mc_version || build.loader) ? (
          <section className="rounded-xl border border-neutral-200 bg-white p-4 text-sm text-neutral-700">
            <span className="font-medium text-neutral-900">Proyecto detectado:</span>{" "}
            Forge {build.mc_version} · Java {build.java_version} · carpeta raíz{" "}
            <code className="rounded bg-neutral-100 px-1">
              {build.root_prefix === "" ? "/" : build.root_prefix}
            </code>
          </section>
        ) : null}

        <section className="rounded-xl border border-neutral-200 bg-white p-6 space-y-5">
          <div>
            <label className="block text-sm font-medium text-neutral-800 mb-1.5">
              ZIP del código fuente del mod
            </label>
            <label
              className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors ${
                zipFile
                  ? "border-emerald-300 bg-emerald-50"
                  : "border-neutral-300 bg-neutral-50 hover:border-neutral-400 cursor-pointer"
              }`}
            >
              <input
                type="file"
                accept=".zip"
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setZipFile(f && f.name.endsWith(".zip") ? f : null);
                  if (f && !f.name.endsWith(".zip")) {
                    setLocalError("Selecciona un archivo .zip");
                  } else {
                    setLocalError(null);
                  }
                }}
              />
              <Upload className="w-5 h-5 text-neutral-500" />
              {zipFile ? (
                <span className="text-sm text-neutral-800">
                  {zipFile.name} ({(zipFile.size / 1024 / 1024).toFixed(1)} MB)
                </span>
              ) : (
                <span className="text-sm text-neutral-500">
                  Haz clic para seleccionar un .zip (máx. 100 MB)
                </span>
              )}
            </label>
          </div>

          <div>
            <span className="block text-sm font-medium text-neutral-800 mb-1.5">
              Dependencias .jar (opcional)
            </span>
            <label className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50 cursor-pointer transition-colors">
              <FilePlus2 className="w-4 h-4 text-neutral-500" />
              Añadir .jar
              <input
                type="file"
                accept=".jar"
                multiple
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []).filter((f) =>
                    f.name.endsWith(".jar"),
                  );
                  setDepFiles((prev) => [...prev, ...files]);
                }}
              />
            </label>
            {depFiles.length > 0 && (
              <ul className="mt-2 space-y-1">
                {depFiles.map((f, i) => (
                  <li
                    key={`${f.name}-${i}`}
                    className="flex items-center justify-between rounded bg-neutral-50 border border-neutral-200 px-3 py-1.5 text-sm"
                  >
                    <span>{f.name}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDepFiles((prev) => prev.filter((_, j) => j !== i))}
                      className="text-neutral-400 hover:text-red-600 transition-colors"
                    >
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {localError && (
            <p className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {localError}
            </p>
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void handleCompile()}
              disabled={!zipFile || busy}
              className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-neutral-700 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Hammer className="w-4 h-4" />}
              Compilar
            </button>
            {build && (
              <button
                type="button"
                onClick={reset}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-40 transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                Nuevo
              </button>
            )}
          </div>
        </section>

        {showLog && build && (
          <section className="rounded-xl border border-neutral-200 bg-white overflow-hidden">
            <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-medium text-neutral-800">
                <Terminal className="w-4 h-4 text-neutral-500" />
                Registro de compilación
              </div>
              <StatusBadge status={build.status} />
            </div>
            <pre className="max-h-96 overflow-auto bg-neutral-950 px-4 py-3 text-xs leading-relaxed text-neutral-200 whitespace-pre-wrap">
              {build.log_text ?? "Esperando el registro del servidor de compilación…"}
            </pre>
          </section>
        )}

        {build && hasArtifact && (
          <section className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
            <span className="text-sm font-medium text-emerald-800">
              Compilación correcta: {build.artifact_path?.split("/").pop()}
            </span>
            <button
              type="button"
              onClick={() => void downloadArtifact()}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 transition-colors"
            >
              <Download className="w-4 h-4" />
              Descargar .jar
            </button>
          </section>
        )}
      </main>
    </div>
  );
}
