# Guía de despliegue gratuito para demostración en clases

Esta guía describe cómo publicar la demo académica de **Medisalud** sin costo ni tarjeta de crédito usando **Neon** (PostgreSQL 16) + **Render** (servicio web full-stack que compila React/Vite y sirve tanto el frontend como la API desde el mismo dominio HTTPS).

> [!IMPORTANT]
> Este entorno es exclusivamente para demostración académica con datos ficticios. Nunca ingreses RUTs, correos ni información clínica real.

---

## 1. Crear la base de datos PostgreSQL 16 en Neon (Free)

1. Crea una cuenta gratuita en [neon.tech](https://neon.tech) y crea un proyecto en **PostgreSQL 16** (región cercana, p. ej. `us-east-1` o `sa-east-1`).
2. Copia la cadena de conexión (`Connection string`, estilo `postgresql://...@.../neondb?sslmode=require`).
3. Desde tu terminal local (en la raíz del repositorio, con `backend` instalado), inicializa el esquema y los datos semilla de demostración sin necesidad de tener `psql` instalado:

```bash
DATABASE_URL="postgresql://..." npm --prefix backend run db:init
```

4. Crea al menos una cuenta individual de secretaría (requerida para acceder al panel administrativo):

```bash
DATABASE_URL="postgresql://..." node backend/src/cli/secretarias.js crear secretaria.demo
```

*(Si el proveedor de PostgreSQL usara un certificado autofirmado y aparece un error TLS, antepone `DB_SSL_REJECT_UNAUTHORIZED=false` al comando.)*

---

## 2. Configurar proveedor de correo para los códigos OTP (MED-29)

El portal público web exige verificar el correo con un código de 6 dígitos antes de reservar o consultar citas. Para que funcione en vivo durante la presentación, configura uno de estos proveedores:

- **Opción A — SendGrid API v3** *(tiene prioridad automática sobre SMTP si se definen `SENDGRID_API_KEY` y `SENDGRID_FROM`)*:
  - `SENDGRID_API_KEY=<tu API Key de SendGrid con permiso Mail Send>`
  - `SENDGRID_FROM=<correo remitente verificado o "Centro Médico Medisalud <correo@dominio>">`
  - `SENDGRID_FROM_NAME=Centro Médico Medisalud` *(opcional si `SENDGRID_FROM` no incluye nombre)*
  - `SENDGRID_REPLY_TO=<correo de respuesta>` *(opcional)*
  - *(Para evitar que los correos caigan en spam, autentica tu dominio con SPF/DKIM en SendGrid en lugar de usar un remitente `@gmail.com`/`@outlook.com` con Single Sender Verification.)*
- **Opción B — Brevo SMTP Free** (300 correos/día gratis, sin tarjeta):
  - `SMTP_HOST=smtp-relay.brevo.com`
  - `SMTP_PORT=587`
  - `SMTP_SECURE=false`
  - `SMTP_USER=<tu login SMTP de Brevo>`
  - `SMTP_PASS=<tu clave SMTP de Brevo>`
  - `SMTP_FROM=<tu correo remitente verificado en Brevo>`
- **Opción C — Gmail con Contraseña de Aplicación** (cuenta dedicada al demo con 2FA activado):
  - `SMTP_HOST=smtp.gmail.com`
  - `SMTP_PORT=587`
  - `SMTP_SECURE=false`
  - `SMTP_USER=<tu-correo-demo@gmail.com>`
  - `SMTP_PASS=<contraseña de aplicación de 16 caracteres>`
  - `SMTP_FROM=<tu-correo-demo@gmail.com>`

---

## 3. Desplegar el servicio full-stack en Render (Free)

Puedes desplegar usando el archivo [`render.yaml`](../render.yaml) incluido (**New → Blueprint**) o manualmente (**New → Web Service**) conectado a la rama `main` del repositorio:

- **Runtime:** Node (`NODE_VERSION=22.22.2`)
- **Branch:** `main`
- **Build Command:**
  ```bash
  npm ci --prefix backend --omit=dev && npm ci --prefix frontend --include=dev && npm --prefix frontend run build
  ```
- **Start Command:**
  ```bash
  npm --prefix backend start
  ```
- **Health Check Path:** `/api/health`

### Variables de entorno obligatorias en Render

| Variable | Valor recomendado | Nota |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Activa validaciones estrictas de producción (MED-30). |
| `TZ` | `America/Santiago` | Garantiza evaluación horaria de Chile. |
| `DATABASE_URL` | *(cadena de Neon)* | El backend activa SSL automáticamente para hosts remotos. |
| `DB_SSL` | `true` | Fuerza TLS hacia PostgreSQL. |
| `DB_POOL_MAX` | `10` | Evita exceder el límite de conexiones del plan gratuito. |
| `DB_CONNECTION_TIMEOUT_MS` | `15000` | Tolera el despertar (*scale-to-zero*) de Neon sin errores transitorios. |
| `NOTIFICATION_POLL_INTERVAL_MS` | `60000` | Intervalo del poller de respaldo en producción para ahorrar compute en Neon. |
| `TRUST_PROXY` | `1` | Lee la IP real del cliente detrás del reverse proxy de Render. |
| `VERIFICATION_HMAC_SECRET` | *(generar con `openssl rand -hex 32`)* | Obligatorio en producción (`>= 32` caracteres aleatorios sin palabras de demo). |
| `PUBLIC_WEB_URL` | `https://<tu-app>.onrender.com` | Usado para enlaces `/?cita_token=...` y CORS (respaldado por `RENDER_EXTERNAL_URL`). |
| `CORS_ORIGINS` | *(opcional, orígenes separados por coma)* | Orígenes adicionales permitidos en producción además de `PUBLIC_WEB_URL`/`RENDER_EXTERNAL_URL`. |
| `VERIFICATION_MAX_SENDS_PER_IP` | `100` | Evita topes `429` cuando toda la sala comparte el mismo WiFi universitario. |
| `SENDGRID_API_KEY`, `SENDGRID_FROM`, `SENDGRID_FROM_NAME`, `SENDGRID_REPLY_TO` | *(del paso 2, Opción A)* | Envío vía SendGrid API v3 (tiene prioridad sobre `SMTP_*`). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | *(del paso 2, Opciones B/C)* | Alternativa SMTP si no se configura SendGrid. |

Una vez publicado, abre `https://<tu-app>.onrender.com/api/health` y verifica `"ok": true` y `"database_status": "CONNECTED"`.

---

## 4. Checklist para el día de la presentación

1. **Despertar el servicio 2 minutos antes:** Render Free suspende la instancia tras 15 min sin tráfico (~30–50 s en despertar). Abre `/api/health` antes de pasar a presentar.
2. **Renovar bloques futuros si pasaron varios días:** `02_seed.sql` genera cupos para los 7 días siguientes a su ejecución. Si desplegaste con anticipación, el día previo vuelve a ejecutar `DATABASE_URL="..." npm --prefix backend run db:init -- --seed-only` o configura horarios desde Secretaría.
3. **Probar extremo a extremo la noche anterior:**
   - Reserva web con OTP real + recepción de comprobante y link `/?cita_token=...`.
   - Consulta en «Consultar mis citas» con OTP.
   - Inicio de sesión de secretaría (`secretaria.demo`), creación/edición de médico, validación de cruces (`PATIENT_OVERLAP` / `BOX_OVERLAP` / `BOX_CONFLICT`) y bitácora de auditoría.
4. **Respaldo local:** mantén `docker compose up -d` probado en tu equipo como plan B por si falla el WiFi de la sala.
