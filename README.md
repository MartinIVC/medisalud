# Medisalud — Gestión de citas médicas

Aplicación web académica que reúne la consulta de disponibilidad horaria, la reserva de citas médicas y la gestión administrativa de agendas en dos portales: pacientes y secretaría. Desarrollada con React, Node.js/Express y PostgreSQL, previene sobreventas y cruces horarios mediante transacciones `SERIALIZABLE` e integra verificación de correo con códigos de un solo uso y notificaciones en cola.

> **Rama `main`: versión integrada y desplegable de demostración académica.** No está conectada a una clínica real ni debe utilizarse con RUTs, correos ni información clínica auténtica. Utiliza únicamente datos ficticios.
>
> **Demo académica en línea:** [https://medisalud-demo.onrender.com](https://medisalud-demo.onrender.com) *(alojada en plan gratuito de Render; si lleva más de 15 minutos inactiva, el primer acceso puede demorar entre 30 y 50 segundos en despertar).*

## Estado de las ramas

| Rama | Alcance |
| --- | --- |
| [`main`](https://github.com/MartinIVC/medisalud/tree/main) | Versión integrada y lista para demostración: portales de paciente y secretaría, verificación OTP por correo y «Consultar mis citas» (MED-29/MED-30), filtro por jornada (MED-28), validación de cruces por box y RUT (MED-31), gestión y desvinculación de profesionales con foto (MED-19/MED-23/MED-24), cuentas individuales y bitácora de auditoría inmutable (MED-25/MED-27), y soporte de despliegue gratuito full-stack. |
| [`develop`](https://github.com/MartinIVC/medisalud/tree/develop) | Rama de integración continua para nuevas funcionalidades y correcciones antes de pasar a `main`. |

## Vista previa

Capturas de referencia con datos ficticios que muestran el flujo de consulta de horarios, comprobante de reserva y gestión desde secretaría. La captura del portal del paciente corresponde a la versión actual (3 de diciembre de 2026); las capturas del comprobante y secretaría son referencias del 5 de noviembre de 2026 *(previas a la incorporación de la verificación OTP y la pestaña de auditoría)*.

### 1. Elegir profesional y horario

El portal del paciente permite consultar la disponibilidad por especialidad, profesional, fecha y jornada, mostrando los horarios de mañana y tarde unificados por profesional antes de iniciar la reserva.

![Portal del paciente con filtro por jornada, foto del profesional y horarios de mañana y tarde unificados en una sola tarjeta](docs/images/portal-paciente.jpg)

### 2. Obtener el comprobante

Al confirmar la reserva, se muestra el código y el detalle de la atención. El aviso por correo queda en cola; la captura no representa una entrega de email confirmada.

![Comprobante de una reserva de demostración confirmada con fecha, horario y código](docs/images/comprobante-reserva.jpg)

### 3. Gestionar la cita desde secretaría

La misma reserva aparece en la agenda, con acciones para cambiarla o cancelarla. Esta captura muestra el panel en una pantalla estrecha, con el filtro de citas reservadas activo.

![Vista adaptable de secretaría con la reserva de demostración y las acciones Cambiar cita y Cancelar cita](docs/images/panel-secretaria.jpg)

## Funcionalidades disponibles

### Portal de pacientes

- Consulta de disponibilidad por especialidad, profesional, fecha y jornada (mañana o tarde), con limpieza rápida de filtros (MED-28) y exclusión automática de horarios cuyo box ya esté ocupado (MED-31).
- Verificación obligatoria del correo electrónico con código OTP de 6 dígitos (HMAC-SHA256, vigencia de 10 minutos, un solo uso y cuotas persistentes) antes de confirmar reservas web (MED-29 y MED-30).
- Reserva con validación canónica de RUT chileno (Módulo 11), comprobante con código de reserva y prevención de cruces horarios por box (`BOX_OVERLAP`) y por RUT del paciente (`PATIENT_OVERLAP`, omitiendo detalles de citas previas en el canal público web) (MED-31).
- Consulta de historial en **«Consultar mis citas»** por RUT y correo verificado mediante código OTP, con respuesta inicial `202` indistinguible (MED-29).
- Confirmación de asistencia o cancelación directa mediante enlace firmado con token (`/?cita_token=...`).
- Catálogo de profesionales con fotografías persistentes, vista ampliada e imagen alternativa.

### Panel de secretaría

- Acceso individual para secretaría con sesiones revocables de ocho horas y administración exclusiva por CLI (MED-25 y MED-26).
- Configuración de agendas en bloques de 15, 20 o 30 minutos (conservando bloques reservados o con historial de citas) y bloqueo/desbloqueo por bloque, médico o feriado global (MED-10).
- Registro de citas presenciales o telefónicas con validación de cruces de horario por box y paciente.
- Cancelación y reprogramación atómica de citas futuras con motivo, liberación o reasignación de cupos y avisos en cola (MED-20).
- Registro y edición de profesionales con RUT normalizado único, validación de colisión de box ante citas futuras (`BOX_CONFLICT`), filtro por especialidad, carga/reemplazo de fotografías PNG/JPEG en PostgreSQL y desvinculación/revinculación protegida conservando agendas e historial (MED-19, MED-23, MED-24 y MED-31).
- **Recuperación asistida de citas** para vincular citas previas a un correo verificado del paciente mediante código OTP (MED-29 y MED-30).
- **Bitácora de auditoría inmutable** de acciones administrativas por cuenta de secretaría, consultable con filtros y libre de PII o credenciales (MED-27).

### Reservas, concurrencia y notificaciones

- Transacciones `SERIALIZABLE` con bloqueo jerárquico (`medicos` → `agendas`), `lock_timeout` de 1,5 s y reintentos con backoff ante errores de serialización (`40001`), evitando sobreventa y solapamientos concurrentes.
- Idempotencia en `POST /api/reservas` mediante la cabecera `Idempotency-Key` (reutiliza el comprobante ante payload idéntico y responde `409 IDEMPOTENCY_CONFLICT` si el payload cambia).
- Zona horaria `America/Santiago` aplicada de forma consistente en horarios futuros, semillas, expiración de códigos y bloqueos.
- Cola persistente con `claim_token` y `lease_until` para confirmaciones, avisos y recordatorios, más un worker dedicado para códigos OTP (`verification-worker.js`).
- Integraciones de correo vía **SendGrid (API HTTPS)** y **SMTP (Nodemailer / Mailpit local)**, y de WhatsApp vía **Twilio**.

Una notificación encolada o marcada como `ACEPTADO` por un proveedor **no equivale a una entrega confirmada** al destinatario. El calendario de secretaría se actualiza mediante consultas periódicas cada dos segundos.

## Limitaciones y alcance académico

- El proyecto es una demostración académica con datos ficticios y no está conectado a una clínica real.
- La validación de entrega real mediante webhooks/callbacks de proveedores y la configuración de dominio propio con SPF/DKIM/DMARC (MED-18) quedan fuera del alcance del entorno académico.
- Los 15 médicos iniciales y los bloques generados por `02_seed.sql` (ventana de 7 días desde la carga) son datos semilla de demostración, no un límite del sistema.
- En el plan gratuito de Render, los puertos SMTP salientes (`25`, `465` y `587`) están bloqueados; para enviar correos reales desde Render Free se debe utilizar **SendGrid por API HTTPS** (`SENDGRID_API_KEY` y `SENDGRID_FROM`).
- Los tiempos de respuesta se evalúan en pruebas automatizadas locales y de CI; no constituyen un SLA de producción.

## Tecnologías y estructura

| Capa | Tecnologías |
| --- | --- |
| Interfaz | React 18, Vite 6, Tailwind CSS 3, Lucide React, Motion |
| API | Node.js `>=22.22.2 <27`, Express 4 |
| Persistencia | PostgreSQL 16 (`pg`) |
| Notificaciones | SendGrid Web API, Nodemailer (SMTP / Mailpit) y Twilio |
| Desarrollo y pruebas | Docker Compose v2, Mailpit, Node.js Test Runner, Testing Library, ESLint y Prettier |

- [`frontend/src/features/`](frontend/src/features/): portada, portal de pacientes, «Consultar mis citas», panel de secretaría, profesionales, recuperación asistida, auditoría y respuesta a citas.
- [`backend/src/services/`](backend/src/services/): agendas, reservas, conflictos de box/RUT, gestión de citas, verificación OTP, cuentas de secretaría y auditoría.
- [`backend/src/notifications/`](backend/src/notifications/): cola de notificaciones, worker de códigos OTP y proveedores de email/WhatsApp.
- [`backend/src/cli/`](backend/src/cli/): administración de cuentas de secretaría (`secretarias.js`) e inicialización idempotente de base de datos (`init-db.js`).
- [`database/`](database/): esquema inicial (`01_init.sql`), datos de demostración (`02_seed.sql`) y migraciones ordenadas (`migrations/`).
- [`shared/rut-cases.json`](shared/rut-cases.json): batería canónica de validación de RUT compartida entre backend y frontend.
- Documentación de apoyo: [Contrato de la API](API_CONTRACT.md), [guía de despliegue gratuito](docs/DESPLIEGUE_DEMO.md), [manual de secretaría](docs/manual-secretaria.md), [protocolo de marcha blanca simulada](docs/protocolo-marcha-blanca.md) y [registros de decisiones (ADRs)](docs/adr/).

## Obtener esta versión

```bash
git clone https://github.com/MartinIVC/medisalud.git
cd medisalud
```

Si ya tenías contenedores activos de otra rama (`develop` u otra copia local), deténlos antes de iniciar esta versión: utilizan los mismos nombres de contenedor y puertos. Para reutilizar un volumen de PostgreSQL previo, revisa antes la sección de migraciones.

## Requisitos

Para levantar Medisalud en tu propio equipo, necesitas Docker instalado y en ejecución junto con Docker Compose v2; no hace falta instalar Node.js ni PostgreSQL localmente. Si accedes a la demostración desplegada en línea, basta con abrir su URL.

- **Windows 10/11:** Docker Desktop instalado y activo, con WSL 2 habilitado.
- **Linux:** Docker Engine y el complemento Docker Compose v2; el usuario debe tener permiso para acceder al daemon.
- **macOS:** Docker Desktop instalado y activo.
- Conexión a internet para descargar imágenes y dependencias durante la primera compilación.

Comprueba que Docker y Compose estén disponibles:

```bash
docker --version
docker compose version
docker info
```

En Linux, si recibes `permission denied` al acceder a `/var/run/docker.sock`, ejecuta los comandos con `sudo` o agrega tu usuario al grupo `docker`. En Windows y macOS, abre Docker Desktop antes de ejecutar Compose.

## Configurar el entorno

Docker Compose puede iniciar el proyecto sin archivo `.env` usando valores locales predeterminados para PostgreSQL y la URL del frontend. Para personalizar el entorno, crea `.env` en la raíz a partir de [`.env.example`](.env.example). Si ya tienes un `.env`, consérvalo y agrega a mano las variables que necesites.

En Linux o macOS:

```bash
cp -n .env.example .env
```

En PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

El archivo `.env` está excluido de Git: guarda allí tus credenciales y nunca lo subas al repositorio. La contraseña de PostgreSQL del ejemplo es solo para demostración local. En un volumen de PostgreSQL ya creado, cambiar estas variables no modifica el usuario, la contraseña ni la base existentes.

No se crean cuentas de secretaría ni contraseñas por defecto. Después de iniciar los servicios, crea la primera cuenta desde la CLI como se indica más abajo. Las variables antiguas `SECRETARY_PASSWORD` y `SECRETARY_TOKEN_SECRET` ya no habilitan el acceso.

### Correo para códigos OTP y comprobantes

Las reservas web y «Consultar mis citas» requieren recibir un código OTP de 6 dígitos por correo. Tienes tres alternativas según el entorno:

1. **Desarrollo o demo local sin credenciales externas (recomendado en local — Mailpit):** inicia con el Compose complementario `docker-compose.mailpit.yml`. Captura todos los correos localmente en [http://127.0.0.1:8025](http://127.0.0.1:8025):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.mailpit.yml up -d --build
   ```
2. **SendGrid por API HTTPS (recomendado para Render Free y despliegues en la nube):** define `SENDGRID_API_KEY` y `SENDGRID_FROM` (con un remitente verificado en SendGrid). Tiene prioridad automática sobre `SMTP_*` y sale por el puerto HTTPS `443`.
3. **SMTP tradicional (solo en local o hosts sin bloqueo SMTP):** descomenta `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` y `SMTP_FROM` en `.env` (por ejemplo, `smtp.gmail.com` en puerto `587` con `SMTP_SECURE=false` y una [contraseña de aplicación de Google](https://support.google.com/mail/answer/185833?hl=es)).

Después de editar la configuración de correo en `.env`, recrea el backend para aplicar los nuevos valores:

```bash
docker compose up -d --force-recreate backend
```

Para despliegues públicos, define `PUBLIC_WEB_URL` con la URL HTTPS del servicio y un `VERIFICATION_HMAC_SECRET` propio de al menos 32 caracteres aleatorios (cuando `NODE_ENV=production` o fuera de `development`/`test`, el backend rechaza arrancar si falta el secreto o si usa palabras de demostración).

## Ejecutar en Windows

1. Instala y abre Docker Desktop (con WSL 2 habilitado).
2. Abre PowerShell en la raíz del proyecto y verifica Docker:

```powershell
docker --version
docker compose version
docker info
```

3. Configura el archivo `.env` siguiendo la sección anterior.
4. Construye e inicia los servicios (agrega `-f docker-compose.yml -f docker-compose.mailpit.yml` si quieres probar códigos OTP en local con Mailpit):

```powershell
docker compose -f docker-compose.yml -f docker-compose.mailpit.yml up -d --build
```

*(Si usarás un proveedor real configurado en `.env`, ejecuta simplemente `docker compose up -d --build`.)*

5. Revisa el estado y los registros del backend:

```powershell
docker compose ps
docker compose logs -f backend
```

6. Si reutilizas un volumen de PostgreSQL previo, aplica las migraciones pendientes. Luego crea la primera cuenta de secretaría desde una terminal interactiva:

```powershell
docker compose exec backend node src/cli/secretarias.js crear secretaria.demo
```

El comando solicita la contraseña sin mostrarla (entre 12 y 256 bytes; no la incluyas como argumento ni en Git).

7. Abre el portal en [http://localhost:5173](http://localhost:5173), verifica la API en [http://localhost:4000/api/health](http://localhost:4000/api/health) y, si iniciaste con Mailpit, abre la bandeja local en [http://127.0.0.1:8025](http://127.0.0.1:8025).

Para detener los contenedores conservando la base de datos:

```powershell
docker compose down
```

`docker compose down -v` también elimina el volumen y todos los datos locales; úsalo solo cuando quieras reiniciar la base desde cero.

## Ejecutar en Linux o macOS

Desde la raíz del proyecto, configura `.env` y levanta el entorno (con Mailpit local para capturar OTPs y comprobantes):

```bash
docker compose -f docker-compose.yml -f docker-compose.mailpit.yml up -d --build
docker compose ps
```

*(Para usar únicamente tu proveedor de correo configurado en `.env`, ejecuta `docker compose up -d --build`.)*

Si tu usuario de Linux no tiene acceso al daemon, antepón `sudo`. Si el volumen ya existía, aplica las migraciones pendientes y luego crea la primera cuenta de secretaría:

```bash
docker compose exec backend node src/cli/secretarias.js crear secretaria.demo
```

Accede al portal en [http://localhost:5173](http://localhost:5173), la API en [http://localhost:4000/api/health](http://localhost:4000/api/health) y Mailpit en [http://127.0.0.1:8025](http://127.0.0.1:8025). Para detener sin borrar datos, ejecuta `docker compose down`.

## Administración de cuentas de secretaría

El acceso al CLI es administrativo; no existe autorregistro público. Para crear, desactivar, reactivar o restablecer una cuenta en Docker:

```bash
docker compose exec backend node src/cli/secretarias.js crear secretaria.demo
docker compose exec backend node src/cli/secretarias.js desactivar secretaria.demo
docker compose exec backend node src/cli/secretarias.js activar secretaria.demo
docker compose exec backend node src/cli/secretarias.js restablecer secretaria.demo
```

Contra una base gestionada remota (por ejemplo, Neon), ejecuta el mismo script localmente anteponiendo `DATABASE_URL` (requiere dependencias instaladas en `backend/`):

```bash
DATABASE_URL="postgresql://..." node backend/src/cli/secretarias.js crear secretaria.demo
```

El nombre de usuario admite entre 3 y 64 letras ASCII, números, puntos, guiones y guiones bajos (normalizado a minúsculas). La contraseña debe tener entre 12 y 256 bytes y se ingresa en el prompt. Desactivar, reactivar o restablecer una cuenta revoca sus sesiones activas. Tras varios intentos fallidos consecutivos, el acceso se bloquea temporalmente por 15 minutos o hasta un restablecimiento administrativo.

## Base de datos y migraciones

En una base local nueva, Docker ejecuta automáticamente `database/01_init.sql` y `database/02_seed.sql` al crear el volumen por primera vez. Para inicializar o renovar los cupos semilla en una base PostgreSQL 16 gestionada (como Neon) sin necesidad de `psql`, usa el inicializador idempotente del backend:

```bash
DATABASE_URL="postgresql://..." npm --prefix backend run db:init
# Opciones disponibles: --schema-only | --seed-only
```

### Actualizar un volumen de PostgreSQL existente

En volúmenes creados antes de una versión posterior, haz un respaldo previo y aplica en orden únicamente las migraciones pendientes de `database/migrations/` (todas ya están incluidas en `database/01_init.sql` para instalaciones nuevas):

| Orden | Archivo | Cambio que incorpora |
| ---: | --- | --- |
| 1 | `20261028_sprint2.sql` | Reglas y restricciones del Sprint 2 (corregir horarios superpuestos antes de aplicarla). |
| 2 | `20261028_medicos_rut_normalizado.sql` | Unicidad de RUT normalizado en `medicos` (si detecta colisiones, se detiene e informa los IDs sin modificar datos). |
| 3 | `20261028_notifications_leases.sql` | Columnas `claim_token` y `lease_until` para toma exclusiva en `notificaciones`. |
| 4 | `20261028_idempotency_response.sql` | Persistencia de respuesta en idempotencia de reservas. |
| 5 | `20261030_gestion_reservas.sql` | Gestión de cancelaciones, cambios de horario y múltiples avisos por cita (MED-20). |
| 6 | `20261103_medicos_foto.sql` | Columnas binarias en PostgreSQL para fotografías de profesionales (MED-23). |
| 7 | `20261107_cuentas_secretaria.sql` | Cuentas individuales y sesiones revocables de secretaría (MED-25/MED-26). |
| 8 | `20261107_desvinculaciones_medico.sql` | Registro de desvinculación y revinculación de profesionales (MED-24). |
| 9 | `20261108_auditoria_acciones_secretaria.sql` | Bitácora inmutable de auditoría de secretaría (MED-27). |
| 10 | `20261125_verificacion_correo_mis_citas.sql` | Vínculos de consulta, verificación OTP, cuotas y acciones de recuperación asistida (MED-29). |

En Linux/macOS:

```bash
docker compose exec -T db psql -U medisalud -d medisalud_db -v ON_ERROR_STOP=1 < database/migrations/<archivo.sql>
```

En PowerShell:

```powershell
Get-Content -Raw .\database\migrations\<archivo.sql> |
  docker compose exec -T db psql -U medisalud -d medisalud_db -v ON_ERROR_STOP=1
```

Sustituye `medisalud` y `medisalud_db` si cambiaste `POSTGRES_USER` o `POSTGRES_DB` en `.env`. Al migrar a `20261107_cuentas_secretaria.sql` sin interrupción, aplica la migración, construye la nueva imagen (`docker compose build backend`), crea al menos una cuenta con `docker compose run --rm --no-deps backend node src/cli/secretarias.js crear secretaria.demo` y luego actualiza el servicio (`docker compose up -d --no-deps backend`).

## Verificación automatizada

Para ejecutar las comprobaciones de calidad localmente necesitas Node.js `>=22.22.2 <27` (referencia en [`.nvmrc`](.nvmrc)). Instala dependencias desde los tres lockfiles y ejecuta la verificación completa:

```bash
npm ci
npm ci --prefix backend
npm ci --prefix frontend
npm run check
```

`npm run check` ejecuta ESLint, verifica el formato con Prettier, corre las pruebas unitarias de backend y frontend (incluidos los contratos compartidos de RUT), valida la sintaxis de arranque del backend y compila el frontend con Vite y Tailwind CSS.

### Pruebas de aceptación y concurrencia (entorno aislado)

Las suites de aceptación modifican datos y solo se ejecutan contra una base local cuyo nombre termine en `_test`, declarada mediante `TEST_DATABASE_URL` y `TEST_API_URL`. Usa el Compose descartable [`docker-compose.test.yml`](docker-compose.test.yml), que levanta PostgreSQL 16 en memoria y Mailpit (`mailpit-test`) sin tocar la base normal del proyecto:

```bash
docker compose -f docker-compose.test.yml down -v
docker compose -f docker-compose.test.yml up -d --build
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:sprint1
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:sprint3
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:gestion-reservas
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:fotos-medicos
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:secretarias
docker compose -f docker-compose.test.yml exec -T backend-test node tests/verify-desvinculacion-medico.js
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:auditoria
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:med29
docker compose -f docker-compose.test.yml exec -T backend-test npm run test:med31
docker compose -f docker-compose.test.yml down -v
```

Para repetir desde una base vacía, ejecuta `down -v` antes de volver a `up`. El entorno de prueba utiliza Mailpit local para validar el flujo completo de códigos OTP y avisos sin contactar proveedores externos. GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta automáticamente `npm run check` y las suites de aceptación sobre PostgreSQL 16 y Mailpit descartables.

- **`test:sprint1`:** lanza 40 consultas de disponibilidad y 40 reservas simultáneas sobre el mismo bloque en carga mixta; verifica p95 <= 2,0 s, una única reserva confirmada y 39 rechazos, además de reservas paralelas en bloques distintos.
- **`test:med29`:** valida extremo a extremo verificación OTP en reservas web, «Consultar mis citas», cuotas, privacidad de respuestas `202` y recuperación asistida con Mailpit.
- **`test:med31`:** valida prevención concurrente (`SERIALIZABLE`) de cruces de box (`BOX_OVERLAP`, `BOX_CONFLICT`) y de paciente (`PATIENT_OVERLAP`), ocultamiento de detalles en canal web y filtrado en `/api/disponibilidad`.

El detalle completo de endpoints, errores estructurados y formato de RUT se encuentra en [API_CONTRACT.md](API_CONTRACT.md).

## Despliegue gratuito para demostración

La rama `main` está preparada para publicarse sin costo usando **Neon** (PostgreSQL 16) + **Render** (servicio web full-stack que compila el frontend y sirve React + Express desde un solo dominio HTTPS) + **SendGrid Web API** (envío de códigos OTP y comprobantes por HTTPS puerto `443`, evitando el bloqueo SMTP del plan gratuito de Render).

Consulta el paso a paso completo en [docs/DESPLIEGUE_DEMO.md](docs/DESPLIEGUE_DEMO.md) junto con el manifiesto [render.yaml](render.yaml).
