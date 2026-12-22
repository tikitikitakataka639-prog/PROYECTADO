import JSZip from "npm:jszip@3.10.1";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function sanitizeModId(raw: string | null): string {
  const id = (raw ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "");
  return id.length > 0 ? id : "mymod";
}

const FORGE_SETTINGS_GRADLE = (modId: string) => `pluginManagement {
    repositories {
        gradlePluginPortal()
        maven { url = 'https://maven.minecraftforge.net/' }
    }
}

plugins {
    id 'org.gradle.toolchains.foojay-resolver-convention' version '0.5.0'
}

rootProject.name = '${modId}'
`;

const MINIMAL_GRADLE_PROPERTIES = `org.gradle.jvmargs=-Xmx3G
org.gradle.daemon=false
`;

const FORGE_GRADLE_PROPERTIES = (modId: string) => `org.gradle.jvmargs=-Xmx3G
org.gradle.daemon=false

minecraft_version=1.20.1
minecraft_version_range=[1.20.1,1.21)
forge_version=47.2.0
forge_version_range=[47,)
loader_version_range=[47,)
mapping_channel=official
mapping_version=1.20.1

mod_id=${modId}
mod_name=${modId}
mod_license=All Rights Reserved
mod_version=1.0.0
mod_group_id=com.modforge.${modId}
mod_authors=ModForge
mod_description=Mod compilado con ModForge.
`;

const FORGE_BUILD_GRADLE = (modId: string, deps: string[]) => `plugins {
    id 'eclipse'
    id 'idea'
    id 'net.minecraftforge.gradle' version '[6.0,6.2)'
}

version = '1.0.0'
group = 'com.modforge.${modId}'

base { archivesName = '${modId}' }

java.toolchain.languageVersion = JavaLanguageVersion.of(17)

minecraft {
    mappings channel: 'official', version: '1.20.1'
}

dependencies {
    minecraft "net.minecraftforge:forge:1.20.1-47.2.0"${deps.length ? `\n    implementation fileTree(dir: 'libs', include: ['*.jar'])` : ""}
}

tasks.named('jar', Jar).configure {
    manifest {
        attributes([
            'Specification-Title': '${modId}',
            'Specification-Version': '1',
            'Implementation-Title': '${modId}',
            'Implementation-Version': '1.0.0'
        ])
    }
    finalizedBy 'reobfJar'
}
`;

interface Detected {
  rootPrefix: string;
  loader: string;
  mcVersion: string;
  javaVersion: string;
  modId: string | null;
  generated: { path: string; content_b64: string }[];
}

async function detectProject(
  bytes: Uint8Array,
  depJars: string[],
): Promise<Detected | { error: string }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return { error: "El archivo subido no es un ZIP válido." };
  }

  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length === 0) return { error: "El ZIP está vacío." };
  if (entries.length > 20000) return { error: "El ZIP contiene demasiados archivos (máximo 20000)." };

  const roots = new Set<string>();
  for (const e of entries) {
    const n = e.name;
    const idx = n.search(/(^|\/)build\.gradle(\.kts)?$/);
    if (idx !== -1 && !n.includes("/build/")) {
      roots.add(n.slice(0, idx === 0 ? 0 : idx + 1));
    }
  }
  if (roots.size === 0) {
    return { error: "No se encontró ningún proyecto Gradle en el ZIP (falta build.gradle o build.gradle.kts)." };
  }

  const has = (root: string, p: string) => !!zip.file(root + p);
  const rootPrefix =
    [...roots].find((r) => has(r, "src/main/resources/META-INF/mods.toml") || has(r, "src/main/resources/fabric.mod.json")) ??
    (roots.has("") ? "" : [...roots].sort((a, b) => a.length - b.length)[0]);

  const readText = async (p: string): Promise<string | null> => {
    const f = zip.file(rootPrefix + p);
    return f ? await f.async("string") : null;
  };

  const buildGradle = (await readText("build.gradle")) ?? (await readText("build.gradle.kts"));
  const gradleProps = await readText("gradle.properties");
  const settingsGradle = (await readText("settings.gradle")) ?? (await readText("settings.gradle.kts"));
  const modsToml = await readText("src/main/resources/META-INF/mods.toml");
  const fabricJson = await readText("src/main/resources/fabric.mod.json");

  const all = [buildGradle, gradleProps].filter(Boolean).join("\n");

  let loader = "desconocido";
  if (/neoforged|neoforge/i.test(all)) loader = "neoforge";
  else if (/fabric-loom|fabricmc|fabric\.mod\.json/i.test(all) || fabricJson) loader = "fabric";
  else if (/minecraftforge|forgegradle|net\.minecraftforge/i.test(all) || modsToml) loader = "forge";

  if (loader !== "forge") {
    return { error: `Cargador detectado: "${loader}". Por ahora ModForge solo compila proyectos Forge 1.20.1.` };
  }

  const m1 = all.match(/minecraft_version\s*[=:]\s*["']([\d.]+)["']/);
  const m2 = all.match(/net\.minecraftforge:forge:([\d.]+)-[\d.]+/);
  const m3 = all.match(/["']?minecraft["']?\s*[=:]\s*["']([\d.]+)["']/);
  const mcVersion = m1?.[1] ?? m2?.[1] ?? m3?.[1] ?? null;
  if (!mcVersion) {
    return { error: "No se pudo detectar la versión de Minecraft en build.gradle o gradle.properties." };
  }
  if (mcVersion !== "1.20.1") {
    return { error: `Versión de Minecraft detectada: ${mcVersion}. Por ahora ModForge solo compila proyectos Forge 1.20.1.` };
  }

  const modId = modsToml?.match(/modId\s*=\s*["']([^"']+)["']/)?.[1] ?? null;
  const javaVersion = "17";

  const generated: { path: string; content_b64: string }[] = [];
  if (!buildGradle) {
    if (!modsToml) {
      return { error: "El proyecto no tiene build.gradle ni mods.toml; no es un proyecto de mod Forge válido." };
    }
    const id = sanitizeModId(modId);
    generated.push({ path: "build.gradle", content_b64: btoa(FORGE_BUILD_GRADLE(id, depJars)) });
    generated.push({ path: "gradle.properties", content_b64: btoa(FORGE_GRADLE_PROPERTIES(id)) });
    if (!settingsGradle) {
      generated.push({ path: "settings.gradle", content_b64: btoa(FORGE_SETTINGS_GRADLE(id)) });
    }
  } else {
    if (!gradleProps) {
      generated.push({ path: "gradle.properties", content_b64: btoa(MINIMAL_GRADLE_PROPERTIES) });
    }
    if (!settingsGradle) {
      generated.push({ path: "settings.gradle", content_b64: btoa(FORGE_SETTINGS_GRADLE(sanitizeModId(modId))) });
    }
  }

  return { rootPrefix, loader, mcVersion, javaVersion, modId, generated };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

    const { buildId } = await req.json();
    if (!buildId || !/^[0-9a-f-]{36}$/i.test(String(buildId))) {
      return json({ error: "Identificador de compilación inválido" }, 400);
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
    if (build.status !== "pendiente" && build.status !== "subiendo") {
      return json({ error: "Esta compilación ya fue procesada. Sube el ZIP de nuevo para reintentar." }, 409);
    }

    const fail = async (message: string, status = 400) => {
      await supabase
        .from("builds")
        .update({ status: "error", log_text: message, updated_at: new Date().toISOString() })
        .eq("id", buildId);
      return json({ error: message }, status);
    };

    const { data: blob, error: dlErr } = await supabase.storage
      .from("modforge-sources")
      .download(`builds/${buildId}/source.zip`);
    if (dlErr || !blob) {
      return fail("No se encontró el ZIP subido. Vuelve a subirlo e inténtalo de nuevo.");
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());

    const { data: depList } = await supabase.storage
      .from("modforge-sources")
      .list(`builds/${buildId}/deps`, { limit: 50 });
    const depJars = (depList ?? [])
      .filter((f) => f.name.endsWith(".jar"))
      .map((f) => f.name);

    const det = await detectProject(bytes, depJars);
    if ("error" in det) return fail(det.error);

    if (det.generated.length > 0) {
      const { error: upErr } = await supabase.storage
        .from("modforge-sources")
        .upload(`builds/${buildId}/generated_files.json`, JSON.stringify(det.generated), {
          contentType: "application/json",
          upsert: true,
        });
      if (upErr) return fail("No se pudieron guardar los archivos Gradle generados.");
    }

    const { error: updErr } = await supabase
      .from("builds")
      .update({
        status: "compilando",
        mc_version: det.mcVersion,
        loader: det.loader,
        java_version: det.javaVersion,
        root_prefix: det.rootPrefix,
        log_text: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", buildId);
    if (updErr) return fail("No se pudo actualizar el estado de la compilación.", 500);

    const ghToken = Deno.env.get("GH_TOKEN");
    const ghRepo = Deno.env.get("MODFORGE_REPO");
    if (!ghToken || !ghRepo) {
      return fail(
        "El motor de compilación no está configurado. Faltan los secretos GH_TOKEN y MODFORGE_REPO en las funciones Edge de Supabase (Dashboard de Supabase → Edge Functions → Secrets). Consulta el archivo github-builder/README.md del proyecto.",
        500,
      );
    }

    const res = await fetch(`https://api.github.com/repos/${ghRepo}/dispatches`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${ghToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ event_type: "modforge-build", client_payload: { build_id: buildId } }),
    });

    if (res.status !== 204) {
      const detail = await res.text().catch(() => "");
      console.error("GitHub dispatch failed", res.status, detail);
      return fail(
        `No se pudo iniciar la compilación en el servidor aislado (GitHub respondió ${res.status}). Revisa el token GH_TOKEN y el repositorio MODFORGE_REPO.`,
        502,
      );
    }

    return json({
      ok: true,
      buildId,
      mcVersion: det.mcVersion,
      loader: det.loader,
      javaVersion: det.javaVersion,
      rootPrefix: det.rootPrefix,
      generatedFiles: det.generated.map((g) => g.path),
    });
  } catch (err) {
    console.error("modforge-create-build error", err);
    return json({ error: "Error inesperado al preparar la compilación" }, 500);
  }
});
