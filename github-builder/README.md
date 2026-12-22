# Configuración del motor de compilación (GitHub Actions)

ModForge no compila en el servidor principal. Usa un repositorio privado dedicado de GitHub donde
un workflow aislado ejecuta Gradle con acceso a los repositorios oficiales de Minecraft y Forge.

## Pasos obligatorios (una sola vez)

1. **Crea un repositorio privado en GitHub** (por ejemplo `modforge-builder`) con al menos un
   archivo (este README sirve).

2. **Copia el workflow**: sube el archivo `.github/workflows/modforge-build.yml` de este proyecto a
   `.github/workflows/modforge-build.yml` en ese repositorio.

3. **Crea un token de GitHub** con permiso `repo` (Classic) o "Contents: read/write + Actions: write"
   (Fine-grained) para ese repositorio:
   https://github.com/settings/tokens

4. **Añade los secretos en Supabase** (Dashboard de Supabase → Edge Functions → Secrets):

   | Secreto | Valor |
   |---|---|
   | `GH_TOKEN` | El token de GitHub del paso 3 |
   | `MODFORGE_REPO` | `usuario/repositorio` (el repo privado del paso 1) |
   | `BUILD_CALLBACK_SECRET` | Una cadena aleatoria larga (genera una cualquiera; la misma va al repo) |

5. **Añade los secretos en el repositorio de GitHub** (Settings → Secrets and variables → Actions):

   | Secreto | Valor |
   |---|---|
   | `MODFORGE_SUPABASE_URL` | La URL de tu proyecto Supabase (termina en `.supabase.co`) |
   | `MODFORGE_SUPABASE_SERVICE_ROLE_KEY` | La clave service_role de Supabase |
   | `MODFORGE_BUILD_CALLBACK_SECRET` | La misma cadena aleatoria del paso 4 |

Sin `GH_TOKEN` y `MODFORGE_REPO` la aplicación mostrará un error claro al pulsar "Compilar"; el
resto del flujo (subida, detección, generación de Gradle) funciona igualmente.
