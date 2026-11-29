# Casa Amapa

Sitio de reservas de Casa Amapa (Next.js 16, Stripe, Resend) con **CALA** como
panel de administración en `/admin`, sobre la base de datos de Supabase del
proyecto. CALA es la fuente de verdad de espacios, precios, disponibilidad y
reservas; la web reserva directamente en CALA. Arquitectura, puesta en marcha y
tareas programadas: **[docs/CALA.md](docs/CALA.md)**.

Las reservas realizadas en el sitio web siempre se cobran al 100% mediante
Stripe. El webhook es la fuente principal de confirmación y un cron reconcilia
Stripe, reintenta correos y libera los checkouts abandonados sin borrar el
historial.

## Desarrollo

```bash
nvm use                      # Node 22
npm install
cp .env.example .env.local   # Supabase, Stripe, Resend, CRON_SECRET
npm run dev                  # web en /es, panel en /admin/
```

## Variables obligatorias en producción

Consulta `.env.example`. En Vercel deben existir, como mínimo:

- `DATA_BACKEND=supabase`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
  y `SUPABASE_SERVICE_ROLE_KEY` (solo servidor).
- `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` y `STRIPE_WEBHOOK_SECRET`, todos del mismo modo (live o test).
- `RESEND_API_KEY`, `EMAIL_FROM` y `CALA_EMAIL_FROM` con dominio verificado, y `ADMIN_EMAIL` como respaldo.
- `CRON_SECRET` y `CALA_SITE_URL`.

Las variables `NEXT_PUBLIC_*` se fijan durante el build; cualquier cambio exige un
nuevo deployment.

## Migraciones y despliegue

El esquema vive en `supabase/migrations` y se aplica con la CLI de Supabase
(`npx supabase db push`) **antes** de activar una versión que lo necesite. Los
pasos completos, incluida la instalación inicial, están en
[docs/CALA.md](docs/CALA.md).

`vercel.json` usa una ejecución diaria por tarea para ser compatible con Vercel
Hobby; las frecuencias reales se programan en cron-job.org (ver docs/CALA.md).

### Release candidate y Stripe Test

Antes de publicar en `main`, crea una rama de release y un deployment Preview de
Vercel. El entorno Preview debe usar recursos completamente separados:

- Un proyecto de Supabase sin datos reales, con las mismas migraciones.
- `STRIPE_SECRET_KEY=sk_test_...` y
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_...` de la misma cuenta sandbox.
- Un endpoint webhook de Stripe Test apuntando a la URL estable de la rama Preview
  y su propio `STRIPE_WEBHOOK_SECRET=whsec_...`.
- Valores Preview independientes para `CRON_SECRET`, correo y almacenamiento.

Los crons de Vercel no se ejecutan en Preview, por lo que durante QA deben
invocarse manualmente con `Authorization: Bearer <CRON_SECRET>`. Si el Preview
tiene Deployment Protection, el webhook de Stripe necesita un bypass de
automatización de Vercel en su URL.

Solo después de validar pago exitoso, pago rechazado, webhook, reconciliación,
correo, calendario y liberación de fechas se debe promover el mismo commit a
Production.

## Stripe

En Stripe Workbench registra un endpoint de webhook snapshot:

```text
https://www.casaamapa.com/api/webhooks/stripe
```

Eventos requeridos:

- `payment_intent.succeeded`
- `payment_intent.processing`
- `payment_intent.payment_failed`
- `payment_intent.canceled`

El `whsec_...` de ese endpoint debe ser exactamente `STRIPE_WEBHOOK_SECRET` del
entorno Production de Vercel. Tras desplegar, realiza un pago de prueba, comprueba
un HTTP 200 en Stripe Workbench y que la reserva aparezca confirmada en CALA
(`/admin/reservas/`), con su pago en Finanzas.

## Calendarios OTA

Las URLs que Casa Amapa entrega a Airbnb/Booking son:

```text
https://www.casaamapa.com/api/ical/export/<unitId>/calendar.ics
```

El feed lo genera CALA: publica las reservas y bloqueos del espacio (y de la casa
completa o sus departamentos), nunca datos del huésped, y omite lo importado de
las OTAs para no hacer eco. Los calendarios de las OTAs se importan en CALA →
Canales.

## Recuperación de incidentes

Nunca borres una reserva pendiente para “destrabar” fechas. El cron consulta su
PaymentIntent antes de expirar el registro. Si Stripe muestra un cobro que no está
en la base, conserva el PaymentIntent y el correo del cliente, revisa sus metadata
y los eventos del webhook, y crea la reserva manual solo después de comprobar que
no haya solapamientos.

## Control de calidad

```bash
npm run verify  # lint, tipos y pruebas (todas las migraciones en PGlite); no escribe en ninguna base
npm run build
```

GitHub verifica PRs y cambios en `main`; Vercel exige `verify` antes de compilar.
El historial de la revisión del 2 de noviembre de 2026 (panel anterior) está en
[AUDIT_2026-11-02.md](AUDIT_2026-11-02.md).
