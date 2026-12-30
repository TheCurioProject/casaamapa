const sections = ["inicio", "calendario", "reservas", "inbox", "huespedes", "inventario", "tarifas", "precios", "canales", "limpieza", "mantenimiento", "finanzas", "plantillas", "mercado", "automatizaciones", "actividad", "equipo", "cuenta", "ajustes", "onboarding"];
/** Every section is the same static shell; anything else is a 404. */
export const dynamicParams = false;
export const generateStaticParams = () => sections.map((section) => ({ section }));
export default function Page() {
  return null;
}
