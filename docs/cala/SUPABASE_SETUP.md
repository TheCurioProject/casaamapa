# Puesta en marcha de CALA desde cero

Guía para levantar CALA con un proyecto Supabase **nuevo** y vacío, el código en
GitHub, el hosting en Vercel y el dominio en Cloudflare. Los pasos van en orden:
cada uno necesita datos del anterior.

> Nunca pegues claves secretas, contraseñas ni la `service_role` en chats,
> issues o commits. Solo van en `.env.local` (tu equipo) y en las variables del
> hosting.

## 1. Código en GitHub

```sh
cd ~/Desktop/cala
git add -A
git commit -m "CALA: punto de partida independiente"
git branch -M main
git remote add origin https://github.com/admincalapms-cell/cala.git
git push -u origin main
```

Comprueba antes con `git status` que no aparece ningún `.env.local` (el
`.gitignore` ya lo excluye).

## 2. Proyecto Supabase

1. Supabase → **New project**. Región cercana a tus clientes, contraseña de base
   de datos larga (guárdala en tu gestor de contraseñas).
2. **Authentication → Sign In / Providers**: desactiva *Allow new users to sign
   up*. CALA crea las cuentas desde el servidor (registro con código e
   invitaciones), así que no hace falta el registro público.
3. **Authentication → URL Configuration**:
   - *Site URL*: `https://TU-DOMINIO/cala/` (mientras pruebas en local:
     `http://localhost:3000/cala/`). Esa página recibe los enlaces de cambio de
     contraseña.
   - *Redirect URLs*: `https://TU-DOMINIO/**` y `http://localhost:3000/**`.
4. **Project Settings → Data API**: deja expuesto solo el esquema `public`.
   **No expongas** `site` ni `pms_private`. RLS se queda activado.
5. **Project Settings → API Keys**: copia la *Project URL*, la clave
   *publishable* (`sb_publishable_…` o `anon`) y la *secret/service_role*.

## 3. Esquema de la base de datos

Con Node 22, desde `~/Desktop/cala`:

```sh
npx supabase login
npx supabase link --project-ref TU_PROJECT_REF   # pide la contraseña de la base
npx supabase db push --dry-run                   # revisa la lista
npx supabase db push
```

Aplica todas las migraciones de `supabase/migrations` en orden. El esquema
`site.*` se crea pero queda vacío: lo usaba la web de Casa Caballo Soñador y
varias funciones de CALA todavía lo nombran, así que no se puede omitir.

No ejecutes `db reset` contra el proyecto remoto.

## 4. Primera organización

Supabase → **SQL Editor** → pega `supabase/first-organization.sql`, cambia el
nombre, la moneda y la zona horaria si quieres, y ejecútalo **una sola vez**.
Devuelve dos UUID: `CALA_ORGANIZATION_ID` y `CALA_DEFAULT_PROPERTY_ID`.

El script crea una organización vacía con una propiedad mínima (1 unidad,
tarifa flexible). El nombre, las unidades y las tarifas se cambian después en
CALA.

## 5. Variables en local

```sh
cp .env.example .env.local
```

Mínimo para arrancar:

```dotenv
DATA_BACKEND=supabase
NEXT_PUBLIC_SUPABASE_URL=https://TU_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SERVICE_ROLE_KEY=...
CALA_ORGANIZATION_ID=...
CALA_DEFAULT_PROPERTY_ID=...
```

`npm run dev` → `http://localhost:3000/admin/` → **Regístrate**. Sin
`RESEND_API_KEY`, el código de 6 dígitos sale en la terminal donde corre
`npm run dev`. La primera persona que se registra se queda como **propietaria**;
después el registro se cierra y el resto del equipo entra por invitación
(Equipo y permisos).

## 6. Correo (Resend + Cloudflare)

1. En resend.com añade tu dominio. Resend te da registros DNS (SPF, DKIM).
   Créalos en Cloudflare → DNS, con el proxy **desactivado** (nube gris).
2. Cuando Resend lo marque como verificado:
   `RESEND_API_KEY=re_…` y `CALA_EMAIL_FROM="CALA <no-reply@TU-DOMINIO>"`.
3. Opcional, bandeja OTA (correos de Airbnb/Booking dentro del Inbox): un
   subdominio de recepción en Resend (p. ej. `inbox.TU-DOMINIO`) con su registro
   MX en Cloudflare. Se conecta desde `/cala/equipo/` → Sistema → Recepción de
   mensajes (ver DEPLOY.md).

## 7. Notificaciones push

```sh
npx web-push generate-vapid-keys
```

`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT=mailto:tu@TU-DOMINIO`.

## 8. Hosting en Vercel

1. vercel.com → **Add New → Project** → importa el repositorio de GitHub.
2. Pega todas las variables de `.env.local` en *Settings → Environment
   Variables*, más `CRON_SECRET` (una cadena aleatoria larga). No subas
   `SUPABASE_DIRECT_URL`.
3. Despliega y prueba `https://TU-PROYECTO.vercel.app/admin/`.
4. Para cobrar por CALA necesitas el plan **Pro**: el plan Hobby es solo para
   uso no comercial.

## 9. Dominio en Cloudflare

1. Vercel → Project → *Settings → Domains* → añade `app.TU-DOMINIO` (o el que
   quieras).
2. En Cloudflare → DNS crea el registro que te indique Vercel (normalmente un
   `CNAME`) con el proxy **desactivado** (nube gris), para que Vercel emita el
   certificado.
3. Actualiza *Site URL* y *Redirect URLs* de Supabase (paso 2.3) con el dominio
   final.

## 10. Tareas programadas

Cada pocos minutos, con la cabecera `Authorization: Bearer <CRON_SECRET>`:

- `GET https://TU-DOMINIO/api/cron/ical/`: calendarios OTA, respuestas
  pendientes y correos a huéspedes.
- `GET https://TU-DOMINIO/api/cron/guest-mail/`: correos programados, push y
  vaciado de la papelera.

`vercel.json` ya llama a `/api/cron/ical/` una vez al día. Para hacerlo cada 5
minutos usa cron-job.org o un Worker de Cloudflare con *Cron Trigger*.

## Verificación

```sh
npm run typecheck && npm run lint && npm test && npm run build
```
