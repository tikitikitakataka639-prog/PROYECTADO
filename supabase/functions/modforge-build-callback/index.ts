import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const MAX_LOG = 200000;
const MAX_JAR = 200 * 1024 * 1024;

const b64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

    const auth = req.headers.get("Authorization") ?? "";
    const token = Deno.env.get("BUILD_CALLBACK_SECRET") ?? "";
    if (token.length === 0 || auth !== `Bearer ${token}`) {
      return json({ error: "No autorizado" }, 401);
    }

    const body = await req.json();
    const buildId: unknown = body?.buildId;
    const outcome: unknown = body?.outcome;
    const log: unknown = body?.log;
    const jarB64: unknown = body?.jarB64;
    const jarName: unknown = body?.jarName;

    if (typeof buildId !== "string" || !/^[0-9a-f-]{36}$/i.test(buildId)) {
      return json({ error: "buildId inválido" }, 400);
    }
    if (outcome !== "exitoso" && outcome !== "fallido" && outcome !== "error") {
      return json({ error: "outcome inválido" }, 400);
    }
    if (typeof log !== "string" || log.length === 0) {
      return json({ error: "Falta el registro de compilación" }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: build, error: buildErr } = await supabase
      .from("builds")
      .select("id, status")
      .eq("id", buildId)
      .maybeSingle();
    if (buildErr || !build) return json({ error: "Compilación no encontrada" }, 404);
    if (build.status !== "compilando") {
      return json({ error: "La compilación no está en curso" }, 409);
    }

    let artifactPath: string | null = null;
    if (outcome === "exitoso") {
      if (typeof jarB64 !== "string" || jarB64.length === 0) {
        return json({ error: "Resultado exitoso sin archivo .jar" }, 400);
      }
      const bytes = b64ToBytes(jarB64);
      if (bytes.byteLength > MAX_JAR) return json({ error: "El .jar supera el tamaño máximo" }, 413);
      const name = typeof jarName === "string" && /^[\w.-]+\.jar$/.test(jarName) ? jarName : "mod.jar";
      artifactPath = `builds/${buildId}/${name}`;
      const { error: upErr } = await supabase.storage
        .from("modforge-artifacts")
        .upload(artifactPath, bytes, {
          contentType: "application/java-archive",
          upsert: true,
        });
      if (upErr) {
        console.error("artifact upload failed", upErr);
        return json({ error: "No se pudo guardar el .jar" }, 500);
      }
    }

    const { error: updErr } = await supabase
      .from("builds")
      .update({
        status: outcome,
        log_text: log.slice(-MAX_LOG),
        artifact_path: artifactPath,
        updated_at: new Date().toISOString(),
      })
      .eq("id", buildId);
    if (updErr) return json({ error: "No se pudo actualizar la compilación" }, 500);

    return json({ ok: true });
  } catch (err) {
    console.error("modforge-build-callback error", err);
    return json({ error: "Error inesperado en el callback" }, 500);
  }
});
