# Seguridad de CALA

Cómo está protegido y qué hay que cuidar al cambiarlo. Las reglas de la base las
vigilan `tests/cala/integration/security.test.ts` y `data-protection.test.ts`; el
resto, `tests/cala/unit/security.test.ts`. La CI no deja publicar si fallan.

## Capas

| Capa | Qué hace |
|---|---|
| Aislamiento entre clientes | Todas las tablas tienen RLS. Nadie escribe tablas: solo funciones que comprueban sesión, membresía, permiso, propiedad y suscripción. Un visitante solo puede llamar `pms_public_calendar` (enlace secreto de 244 bits). |
| Sesión | Cookie `HttpOnly`, `Secure`, `SameSite=Lax`. Cerrar sesión surte efecto al momento también en la base (`session_alive`). |
| Peticiones | Origen exacto en todo lo que cambia datos, cuerpo limitado, validación con Zod, errores sin detalles internos. |
| Intentos | `src/lib/cala/throttle.ts`: por cuenta, visitante y espacio. La base solo guarda huellas, nunca correos ni IP. Si la base no responde, deja pasar (siguen los límites de Supabase). |
| Contraseñas | 8 a 72 bytes; se rechazan las que se adivinan primero. Cambiarla cierra las demás sesiones. |
| Navegador | CSP por hash, sin marcos ajenos (salvo el calendario público), HSTS, COOP, CORP en la API, permisos apagados. |
| Salidas del servidor | Calendarios solo a HTTPS público; push solo a Google, Mozilla, Microsoft y Apple; SMTP siempre cifrado; respuestas a OTAs solo a sus dominios exactos. |
| Correo a huéspedes | Por día: 100 en prueba, 600 de pago. En turnos: un cliente no detiene la cola de otro. |
| Webhooks y cron | Firma (Stripe, Mercado Pago y Resend) y clave comparada en tiempo constante. |
| Documentos | Privados, enlaces firmados que caducan, solo tipos conocidos y nombre acorde al tipo. |
| Publicación | Acciones de GitHub fijadas por commit, permisos de solo lectura, solo se publica el commit de `main` que pasó la CI. |

## Varias pestañas en el mismo dispositivo

Las cookies son de todo el navegador, así que cada petición dice qué persona y
qué espacio muestra su pestaña (`X-Cala-User`, `X-Cala-Org`; `src/cala/lib/tabs.ts`):

- Otra cuenta entró en otra pestaña: el servidor responde `SESSION_CHANGED` sin
  hacer nada, y la pestaña vieja se vacía y abre la cuenta actual.
- Dos espacios de la misma persona: invitar, cobrar, soporte y documentos actúan
  en el de la pestaña. La cookie `cala-org` solo sirve cuando nadie lo dice.
- Cerrar sesión en una vacía todas al momento, también las ocultas
  (`src/cala/lib/session-mark.ts`).
- Cerrar sesión apaga los avisos push de ese dispositivo; si entra otra persona,
  también los que dejó la anterior (`src/cala/lib/push-device.ts`).
- Renovar la sesión y cerrarla van por turnos (Web Locks), para que una
  renovación no reviva una sesión cerrada.
- Lo que una pestaña pasa a otra viaja en memoria, nunca a disco. Una pestaña
  nueva no muestra nada de eso hasta que el servidor confirma persona y permisos.

Una pantalla que consulte cada cierto tiempo usa `usePolling` + `shareRead`, y
toda llamada a la API del panel usa `api()` o `calaFetch`, nunca `fetch` directo.

## Contra la pérdida de datos

| Quién o qué | Qué pasa |
|---|---|
| Clave de servicio robada | No puede leer, cambiar ni vaciar tablas: solo llamar a las funciones del servidor. |
| Error en el editor SQL | Se rechaza borrar o cambiar filas de varios clientes a la vez, vaciar (`truncate`) o eliminar tablas y columnas, y borrar huéspedes, propiedades o espacios. |
| Borrar a un usuario en Supabase → Authentication | Se rechaza mientras tenga un espacio o sea del equipo CALA (`ACCOUNT_IN_USE`). |
| Alguien borra en el panel | Queda copia 30 días y se puede devolver tal como estaba. |
| «Eliminar mi cuenta» | El espacio se cierra y se borra a los 7 días. Su dueño lo recupera entrando; soporte, desde el panel del equipo. |

**No protege** de quien entre al dashboard de Supabase y elimine el *proyecto*
entero: para eso, verificación en dos pasos y copias fuera de Supabase.

**Devolver algo borrado** (SQL Editor; el identificador está en la dirección del
cliente en el panel del equipo). No pisa lo que ya existe:

```sql
select tbl, at, data from pms_private.deleted_rows
 where organization_id = '<cliente>' order by at desc limit 50;
select pms_private.recover_deleted('<cliente>', now() - interval '2 hours');
```

**Cambio masivo a propósito** (una migración que de verdad deba hacerlo):

```sql
begin;
set local cala.allow = 'bulk';
-- …
commit;
```

## Al agregar algo

- **Función nueva en la base:** nace cerrada. Da `grant execute` solo a quien la
  use y agrégala a la lista de la prueba.
- **Tabla nueva:** `enable row level security`, columna `organization_id`, los
  disparadores `keep_deleted` y `refuse_truncate` y, si se lee desde el panel,
  su política. Si el servidor la usa directamente, `grant` a `service_role`.
- **Ruta nueva que cambia datos:** `assertOrigin`, Zod y `requireCalaAccess` o
  `requireStaff`. Si envía correos o sale a internet, `throttle`.
- **Servicio externo nuevo en el navegador:** agrégalo a la CSP en
  `next.config.ts` y `scripts/cloudflare-static.mjs`.

## Ajustes fuera del código

- [ ] **Verificación en dos pasos**, en este orden: Google (correo de soporte),
      GitHub, Cloudflare, Supabase, Resend, Stripe. Guarda los códigos de
      recuperación fuera del teléfono.
- [ ] **Cloudflare → calapms.com → Security → Security rules → Create rule →
      Rate limiting rules:** *URI Path* empieza por `/api/`, 100 peticiones en
      10 segundos, *Block* 10 segundos (lo que permite el plan gratis).
- [ ] **cron-job.org:** las dos tareas con `https://calapms.com/…`. Después se
      apaga `workers.dev` con `"workers_dev": false` en `wrangler.jsonc`:
      apagarlo solo en el dashboard se revierte en la siguiente publicación.
- [ ] **Supabase → Authentication → Sign In / Providers → Email:** activar que
      pida reautenticación al cambiar la contraseña, y probar «Olvidé mi
      contraseña». No activar «Require current password»: quien la olvidó no la
      sabe.
- [ ] **Copias de seguridad** de la base: Supabase solo las hace en Pro.

La protección de la rama `main` no está disponible en repositorios privados del
plan gratis de GitHub. La publicación ya exige que pase la CI.

## Si se filtra una clave

1. Rotarla en su servicio y con `wrangler secret put`.
2. `SUPABASE_SERVICE_ROLE_KEY`: anula los códigos pendientes. Las contraseñas
   SMTP siguen si `CALA_SECRET_KEY` no cambió.
3. `CALA_SECRET_KEY`: cada cliente vuelve a conectar su correo de envío.
4. Cerrar sesiones: Supabase → Authentication → Users.
