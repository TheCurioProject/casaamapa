# CALA en Casa Amapa

El panel de administración de casaamapa.com es CALA (copiado de `~/Desktop/cala`,
sin la landing ni las partes SaaS) y usa la misma base de datos de Supabase de
siempre. CALA es la fuente de verdad: la web lee de CALA los espacios, precios y
disponibilidad, y cada pago con Stripe crea o confirma una reserva en CALA.

| Qué | Dónde |
|---|---|
| Panel | `/admin/` (inicio de sesión en `/admin/login/`) |
| Restablecer contraseña, calendario incrustable | `/cala/`, `/cala/disponibilidad/<token>/` |
| Código de CALA | `cala/`, `lib/cala/`, `app/(panel)/`, `app/api/cala/`, `app/api/cron/{ical,guest-mail}/` |
| Puente web → CALA | `lib/web-booking.ts` y `supabase/migrations/20270101000000_amapa_install.sql` |
| Tablas del panel anterior (Prisma) | esquema `amapa_legacy`, intactas, sin uso |
| Pruebas | `npm test` (incluye todas las migraciones en PGlite) |

## Qué cambió respecto a CALA

- **Instalación única**: una organización "Casa Amapa", siempre activa, sin
  suscripción, sin límites de plan, sin registro público, sin panel del equipo
  CALA y sin soporte. El dueño no puede borrar su cuenta desde el panel (borraría
  todo); los miembros del equipo sí pueden borrar la suya.
- **Tema "Amapa"** (colores del panel anterior) por defecto; los temas de CALA
  siguen disponibles en Configuración → Apariencia. Vive completo en
  `cala/styles/amapa.css`, que se importa al final.
- **Precios inteligentes**: sugerencias, límites por espacio, pronóstico y año
  contra año, sin IA y sin plan. Nada cambia de precio hasta que alguien lo
  aplica. **Precio por lote** está en Tarifas y restricciones.
- **Temporada alta** en amarillo en calendarios, tarifas y precios. Desde el 1 de
  septiembre el cron de calendarios busca el calendario escolar de la SEP del
  ciclo siguiente (`lib/cala/seasons.ts`); mientras no lo tenga, usa fechas
  calculadas.
- **Casa y departamentos**: "Casa completa" es la unidad padre de Tierra, Agua y
  Aire, así que reservar una cierra las otras (como antes).
- **Cargo con tarjeta**: los espacios que tenían "comisión de Stripe" conservan el
  5 % en la web (`amapa_web.listings.card_fee_bps`). En CALA aparece como cargo
  aparte en el folio.
- **URLs sin cambios** para terceros: el webhook de Stripe
  (`/api/webhooks/stripe`) y los calendarios que ya tienen Airbnb y Booking
  (`/api/ical/export/<espacio>/calendar.ics`) siguen funcionando; ahora los sirve
  CALA.

## Flujo de una reserva web

1. La web pide a CALA los días ocupados (`amapa_web_unavailable`) y los precios
   (`amapa_web_catalog`).
2. Al pagar, `amapa_web_hold` valida en CALA y aparta las fechas: reserva
   `pending`, origen `website`, 30 minutos. CALA no la anuncia todavía.
3. Stripe confirma por webhook (o al volver el navegador): la reserva pasa a
   `confirmed`, se registra el pago y CALA avisa en la campana y por push. La web
   envía el comprobante al huésped y el aviso por correo, como siempre.
4. Si nadie paga, el cron consulta Stripe y libera las fechas sin anunciar una
   cancelación. Si un pago llega tarde y las fechas ya se vendieron, se guarda el
   pago y la reserva queda marcada "Revisar pago web".

## Puesta en marcha (una sola vez)

Hazlo primero en una copia (paso 0) y después en producción, a una hora de poco
tráfico. Entre los pasos 3 y 5 la web publicada no puede reservar: el código
anterior busca tablas que ya se movieron. Ten listo el deployment nuevo antes de
empezar para que ese intervalo dure minutos. Los webhooks de Stripe que fallen en
ese intervalo se reintentan solos.

0. **Prueba en una copia.** Crea un proyecto de Supabase aparte, restaura un
   respaldo de producción (`pg_dump` / *Database → Backups*) y repite los pasos
   1–6 contra él con un deployment Preview de Vercel y las claves de Stripe Test.
1. **Variables en Vercel** (Production y Preview, ver `.env.example`):
   `DATA_BACKEND=supabase`, `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
   `CALA_SITE_URL=https://www.casaamapa.com`, `CALA_EMAIL_FROM`, `VAPID_*`
   (`npx web-push generate-vapid-keys`). Ya no se usan `DATABASE_URL`,
   `DIRECT_URL`, `AUTH_SECRET` ni `ADMIN_INITIAL_PASSWORD`.
2. **Supabase Auth** → *URL Configuration*: *Site URL*
   `https://www.casaamapa.com/cala/`; *Redirect URLs* `https://www.casaamapa.com/**`.
   Desactiva el registro público (*Authentication → Sign In / Providers → Allow new
   users to sign up*): las cuentas se crean por invitación desde el panel.
3. **Migraciones**, desde tu equipo con la conexión directa:
   ```bash
   npx supabase db push --remote="$SUPABASE_DIRECT_URL" --dry-run   # revisa la lista
   npx supabase db push --remote="$SUPABASE_DIRECT_URL"
   ```
   La primera (`20260901000000_amapa_legacy.sql`) mueve las tablas de Prisma a
   `amapa_legacy` antes de que CALA cree las suyas.
4. **Instalación e importación**:
   ```bash
   npm run amapa:install -- tu-correo@casaamapa.com "Tu nombre"
   ```
   Crea tu cuenta de dueño (pide la contraseña), el espacio "Casa Amapa" y copia
   unidades, precios por noche, reservas vigentes (con huésped y pagos), bloqueos
   manuales, el correo de avisos y los enlaces iCal de las OTAs. Muestra cuántos
   importó. Volver a ejecutarlo no duplica nada.
5. **Publica** el deployment nuevo y llama una vez el cron de calendarios para traer
   los bloqueos de Airbnb y Booking:
   ```bash
   curl -H "Authorization: Bearer $CRON_SECRET" https://www.casaamapa.com/api/cron/ical/
   ```
6. **Comprueba**: entra a `/admin/login/`, revisa Calendario y Reservas, abre
   `/api/ical/export/tierra/calendar.ics`, haz una reserva de prueba en la web con
   Stripe Test y verifica que aparece confirmada en CALA.

## Tareas programadas

Vercel Hobby solo permite una ejecución diaria (`vercel.json`). Para que CALA lea
los calendarios y envíe correos a tiempo, programa en cron-job.org, con el
encabezado `Authorization: Bearer <CRON_SECRET>`:

| URL | Frecuencia |
|---|---|
| `https://www.casaamapa.com/api/cron/ical/` | cada 15 minutos |
| `https://www.casaamapa.com/api/cron/guest-mail/` | cada 5 minutos |
| `https://www.casaamapa.com/api/cron/cleanup` | cada 10 minutos (libera checkouts sin pagar) |

## Actualizar CALA más adelante

El código de CALA vive en este repositorio. Para traer cambios del proyecto
original, compara `~/Desktop/cala/src/cala` con `cala/` (y `src/lib/cala` con
`lib/cala`, `src/app/(panel)` con `app/(panel)`), copia lo nuevo y conserva los
cambios de esta instalación: buscar `Casa Amapa` y `Single installation` en el
código. Las migraciones nuevas de CALA se copian a `supabase/migrations/`. Si alguna
redefine `pms_private.subscription_writable`, `plan_allows` o `plan_limits`, o
vuelve a dar acceso a `pms_provision_workspace`, agrega después una migración de
Amapa que deje la instalación única como está en `20270101000000_amapa_install.sql`.
Después: `npm run verify`.

Seguridad y protecciones de datos de CALA: [cala/SEGURIDAD.md](cala/SEGURIDAD.md).
