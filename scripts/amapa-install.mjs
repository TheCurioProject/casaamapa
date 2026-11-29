// Instala CALA para Casa Amapa, una sola vez, después de aplicar las migraciones
// de supabase/migrations (ver docs/CALA.md):
//   npm run amapa:install -- dueño@casaamapa.com "Nombre del dueño"
// Crea (o reutiliza) la cuenta del dueño en Supabase Auth, abre el espacio
// "Casa Amapa" e importa los datos del panel anterior (esquema amapa_legacy):
// unidades, precios por noche, reservas vigentes, bloqueos y enlaces iCal.
// La contraseña se lee de la entrada estándar: no queda en el código ni en los
// argumentos. Volver a ejecutarlo no duplica nada.
import { createInterface } from "node:readline/promises";
import { createClient } from "@supabase/supabase-js";

const [email, name = "Casa Amapa"] = process.argv.slice(2);
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!email || !url || !key) throw new Error("Faltan el correo o NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");

const db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
const { data: existing, error: lookup } = await db.rpc("pms_service_user_by_email", { address: email });
if (lookup) throw new Error(`¿Aplicaste las migraciones? ${lookup.message}`);

let owner = existing;
if (!owner) {
  const input = createInterface({ input: process.stdin, output: process.stdin.isTTY ? process.stderr : undefined, terminal: process.stdin.isTTY });
  // What is typed is not shown on screen.
  const ask = input.question("Contraseña para la cuenta nueva (no se muestra): ");
  input._writeToOutput = () => {};
  const password = (await ask).trim();
  process.stderr.write("\n");
  input.close();
  if (password.length < 12) throw new Error("Usa al menos 12 caracteres.");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
  if (error) throw new Error(error.message);
  owner = data.user.id;
}

const { data: result, error } = await db.rpc("amapa_web_bootstrap", { owner, owner_email: email });
if (error) throw new Error(error.message);
if (!result.created) {
  console.log("✓ Casa Amapa ya estaba instalada. Entra por /admin/login/");
} else {
  const i = result.imported;
  console.log(`✓ Casa Amapa instalada (${existing ? "cuenta existente" : "cuenta nueva"}).`);
  console.log(`  Reservas: ${i.reservations} · Precios por noche: ${i.prices} · Bloqueos: ${i.blocks} · Calendarios iCal: ${i.calendarLinks}`);
  for (const skipped of i.skippedCalendarLinks ?? []) console.log(`  ⚠ Calendario no importado (agrégalo en Canales): ${skipped}`);
  console.log("  Siguiente: llama una vez /api/cron/ical/ para traer los bloqueos de Airbnb y Booking. Entra por /admin/login/");
}
