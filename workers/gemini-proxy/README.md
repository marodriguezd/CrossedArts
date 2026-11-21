# CrossedArts Gemini Proxy (Cloudflare Worker)

Proxy serverless ligero para mantener `GEMINI_API_KEY` fuera del bundle estático de GitHub Pages (`frontend/dist`).

## Cómo funciona
- El navegador envía las peticiones únicamente al Worker (`VITE_GEMINI_PROXY_URL`).
- El Worker valida `Origin` contra `ALLOWED_ORIGINS`, restringe el modelo a `ALLOWED_MODELS` (`gemini-3.5-flash-lite`), limita el tamaño de entrada (64 KB) y salida (`maxOutputTokens <= 2048`), y adjunta en el servidor la cabecera `x-goog-api-key` con el secreto `GEMINI_API_KEY`.
- Detecta automáticamente claves de Vertex AI Express Mode (`AQ.*` → `aiplatform.googleapis.com`) o Google AI Studio (`AIza*` → `generativelanguage.googleapis.com`).

## Activación en GitHub Actions + Cloudflare
1. Crea un token de API en Cloudflare con permiso **Edit Cloudflare Workers** y copia tu **Account ID**.
2. Añádelos en **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `GEMINI_API_KEY` (ya configurado para este repositorio)
3. Ejecuta el workflow **Deploy Gemini Proxy Worker** (`workflow_dispatch`) para desplegar el Worker y sincronizar `GEMINI_API_KEY` como secreto en Cloudflare.
4. Copia la URL pública resultante (`https://crossedarts-gemini-proxy.<tu-subdominio>.workers.dev`) en **Settings → Secrets and variables → Actions → Variables** como `GEMINI_PROXY_URL`.
5. Vuelve a ejecutar el workflow **Deploy CrossedArts to GitHub Pages**: el build inyectará `VITE_GEMINI_PROXY_URL` sin exponer jamás `GEMINI_API_KEY` en el JS público.
