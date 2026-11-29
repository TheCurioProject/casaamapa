/**
 * Welcome guide: the first thing a new account sees, and always available in
 * «Asistente CALA → Guía de bienvenida». It is one day by the sea, from dawn to
 * night: each chapter teaches one thing and only «Continuar» moves the clock.
 * Every chapter says what it needs, so each role learns only what it can use.
 */
import type { AssetId } from "@/cala/assets/registry";
import type { Permission } from "@/cala/domain/model";

export type Moment = "dawn" | "day" | "sunset" | "night";
export type ChapterId =
  | "welcome"
  | "property"
  | "home"
  | "calendar"
  | "channels"
  | "messages"
  | "team"
  | "money"
  | "pocket"
  | "done";

type Text = { es: string; en: string };
/** `touch`: where a finger does it differently from a mouse. */
export interface Point extends Text {
  icon: AssetId;
  /** Seconds of the scene this point is about. */
  at: [number, number];
  touch?: Text;
  need?: Permission;
}
interface Copy {
  eyebrow: string;
  /** *Asterisks* mark italics. */
  title: string;
  lead: string;
}
export interface Chapter {
  id: ChapterId;
  moment: Moment;
  hour: string;
  /** Length of its scene. */
  ms: number;
  /** Section of the panel where this lives. */
  path?: string;
  permission?: Permission;
  es: Copy;
  en: Copy;
  points: Point[];
}

const chapter = (base: Omit<Chapter, "es" | "en" | "points">, es: Copy, en: Copy, points: Point[] = []): Chapter => ({
  ...base,
  es,
  en,
  points,
});

export const chapters: Chapter[] = [
  chapter(
    { id: "welcome", moment: "dawn", hour: "06:30", ms: 5200 },
    {
      eyebrow: "Bienvenida",
      title: "Hola, {name}. Esto es *CALA.*",
      lead: "Tu calendario, tus canales, tus huéspedes y tu equipo, en un solo lugar. Un paseo de dos minutos y sabrás por dónde empezar.",
    },
    {
      eyebrow: "Welcome",
      title: "Hello, {name}. This is *CALA.*",
      lead: "Your calendar, your channels, your guests and your team, in one place. A two-minute stroll and you'll know where to start.",
    },
  ),
  chapter(
    { id: "property", moment: "dawn", hour: "07:30", ms: 9000, path: "inventario", permission: "inventory.write" },
    {
      eyebrow: "Tu propiedad",
      title: "Tu casa ya *tiene lugar.*",
      lead: "{property} ya está en CALA. Dale forma en Inventario: todo lo demás parte de ahí.",
    },
    {
      eyebrow: "Your property",
      title: "Your place already *has a home.*",
      lead: "{property} is already in CALA. Shape it in Inventory: everything else starts there.",
    },
    [
      {
        icon: "bed",
        at: [0.5, 3.4],
        es: "Agrega tus habitaciones, cabañas o la casa completa, con su capacidad y su tarifa base.",
        en: "Add your rooms, cabins or the entire home, with their capacity and base rate.",
      },
      {
        icon: "settings",
        at: [3.4, 6.2],
        es: "En los ajustes de la propiedad pon dirección, horarios e impuestos.",
        en: "In the property settings enter its address, check-in times and taxes.",
      },
      {
        icon: "plus",
        at: [6.2, 9],
        need: "property.write",
        es: "¿Tienes otro alojamiento? «Nueva propiedad» lo registra paso a paso.",
        en: "Have another place? «New property» registers it step by step.",
      },
    ],
  ),
  chapter(
    { id: "home", moment: "day", hour: "09:00", ms: 8800, path: "inicio" },
    {
      eyebrow: "Inicio",
      title: "Tu día, *de un vistazo.*",
      lead: "Inicio te recibe con lo que importa hoy y lo que necesita tu atención.",
    },
    {
      eyebrow: "Home",
      title: "Your day, *at a glance.*",
      lead: "Home greets you with what matters today and what needs your attention.",
    },
    [
      {
        icon: "arrival",
        at: [0.5, 3.1],
        es: "Llegadas, salidas y quién está en casa, apenas abres CALA.",
        en: "Arrivals, departures and who is in house, as soon as you open CALA.",
      },
      {
        icon: "property",
        at: [3.1, 5.7],
        es: "Arriba eliges la propiedad: todo lo que ves y guardas es de ella.",
        en: "Pick the property at the top: everything you see and save belongs to it.",
      },
      {
        icon: "search",
        at: [5.7, 8.8],
        es: "Con «Buscar en CALA» (⌘K) saltas a cualquier sección o reserva.",
        en: "«Search CALA» (⌘K) jumps to any section or reservation.",
        touch: { es: "Con la lupa saltas a cualquier sección, huésped o reserva.", en: "The magnifier jumps to any section, guest or reservation." },
      },
    ],
  ),
  chapter(
    { id: "calendar", moment: "day", hour: "11:00", ms: 11500, path: "calendario", permission: "reservation.read" },
    {
      eyebrow: "Calendario",
      title: "El calendario es *tu mapa.*",
      lead: "Cada fila es una habitación y cada barra una estancia.",
    },
    {
      eyebrow: "Calendar",
      title: "The calendar is *your map.*",
      lead: "Each row is a room and each bar is a stay.",
    },
    [
      {
        icon: "reservation",
        at: [0.5, 4.8],
        need: "reservation.write",
        es: "Arrastra sobre días libres para crear una reserva o un bloqueo.",
        en: "Drag across free days to create a reservation or a block.",
        touch: { es: "Mantén pulsado un día libre y desliza para crear una reserva o un bloqueo.", en: "Press and hold a free day and slide to create a reservation or a block." },
      },
      {
        icon: "move-reservation",
        at: [4.8, 8.4],
        need: "reservation.write",
        es: "Mueve una estancia de fecha o habitación: CALA revisa disponibilidad y precio antes.",
        en: "Move a stay to another date or room: CALA checks availability and price first.",
      },
      {
        icon: "check-in",
        at: [8.4, 11.5],
        es: "Ábrela para hacer check-in, ver su cuenta o editar al huésped.",
        en: "Open it to check in, see its bill or edit the guest.",
      },
    ],
  ),
  chapter(
    { id: "channels", moment: "day", hour: "12:30", ms: 9600, path: "canales", permission: "channel.manage" },
    {
      eyebrow: "Canales",
      title: "Airbnb y Booking, *en sintonía.*",
      lead: "El asistente conecta cada habitación con su calendario iCal, en los dos sentidos.",
    },
    {
      eyebrow: "Channels",
      title: "Airbnb and Booking, *in tune.*",
      lead: "The assistant connects each room with its iCal calendar, both ways.",
    },
    [
      {
        icon: "channels",
        at: [0.5, 4.6],
        es: "Pega el enlace de Airbnb, Booking, Vrbo o Expedia: sus reservas aparecen solas.",
        en: "Paste the link from Airbnb, Booking, Vrbo or Expedia: their bookings show up by themselves.",
      },
      {
        icon: "copy",
        at: [4.6, 7.2],
        es: "Copia allá el enlace de CALA: lo que vendes aquí se bloquea en cada canal.",
        en: "Copy CALA's link there: what you sell here gets blocked on every channel.",
      },
      {
        icon: "message",
        at: [7.2, 9.6],
        es: "Conecta también sus correos y responde sus mensajes desde tu Inbox.",
        en: "Connect their e-mails too and answer their messages from your Inbox.",
      },
    ],
  ),
  chapter(
    { id: "messages", moment: "day", hour: "14:00", ms: 9800, path: "inbox", permission: "message.read" },
    {
      eyebrow: "Mensajes",
      title: "Responde a todos *desde un lugar.*",
      lead: "Inbox reúne la conversación de cada estancia, con su reserva a la mano.",
    },
    {
      eyebrow: "Messages",
      title: "Answer everyone *from one place.*",
      lead: "Inbox gathers each stay's conversation, with its reservation at hand.",
    },
    [
      {
        icon: "inbox",
        at: [0.5, 2.6],
        es: "Los mensajes de tus canales llegan a una sola bandeja.",
        en: "Messages from your channels arrive in a single inbox.",
      },
      {
        icon: "message",
        at: [2.6, 5.4],
        need: "message.write",
        es: "Las plantillas ponen solas el nombre, las fechas y la habitación.",
        en: "Templates fill in the name, the dates and the room by themselves.",
      },
      {
        icon: "email",
        at: [5.4, 9.8],
        es: "Y los correos automáticos salen a su hora: confirmación, cómo llegar y despedida.",
        en: "And automatic e-mails go out on time: confirmation, directions and farewell.",
      },
    ],
  ),
  chapter(
    { id: "team", moment: "sunset", hour: "16:30", ms: 9200, path: "limpieza" },
    {
      eyebrow: "Tu equipo",
      title: "Cada quien, *en lo suyo.*",
      lead: "Recepción, limpieza y mantenimiento trabajan desde su propio celular.",
    },
    {
      eyebrow: "Your team",
      title: "Everyone *in their place.*",
      lead: "Front desk, housekeeping and maintenance work from their own phones.",
    },
    [
      {
        icon: "team",
        at: [0.5, 3],
        need: "team.manage",
        es: "Invítalos en «Equipo y permisos»: cada rol ve solo lo que le toca, sin costo extra.",
        en: "Invite them in «Team & permissions»: each role sees only its part, at no extra cost.",
      },
      {
        icon: "clean-room",
        at: [3, 5.4],
        es: "En Housekeeping cada unidad está por limpiar, limpia o inspeccionada.",
        en: "In Housekeeping each unit is dirty, clean or inspected.",
      },
      {
        icon: "check",
        at: [5.4, 9.2],
        es: "Las tareas se asignan y se marcan al terminar; tú lo ves al momento.",
        en: "Tasks are assigned and ticked off when done; you see it right away.",
      },
    ],
  ),
  chapter(
    { id: "money", moment: "sunset", hour: "18:00", ms: 10400, path: "finanzas", permission: "finance.read" },
    {
      eyebrow: "Tarifas y finanzas",
      title: "Precios y cuentas, *claros.*",
      lead: "Lo que cobras cada noche y lo que entra cada mes, sin hojas de cálculo.",
    },
    {
      eyebrow: "Rates and finance",
      title: "Prices and accounts, *clear.*",
      lead: "What you charge each night and what comes in each month, without spreadsheets.",
    },
    [
      {
        icon: "rates",
        at: [0.5, 3.8],
        need: "rates.write",
        es: "En Tarifas toca una noche y escribe su precio; aplica reglas por fechas.",
        en: "In Rates tap a night and type its price; apply rules by dates.",
      },
      {
        icon: "payment",
        at: [3.8, 6.6],
        need: "finance.write",
        es: "Registra los pagos en la cuenta de cada estancia y el saldo se pone al día.",
        en: "Record payments on each stay's bill and its balance is updated.",
      },
      {
        icon: "finance",
        at: [6.6, 10.4],
        es: "Finanzas suma ingresos, ocupación y saldos; descárgalos en CSV.",
        en: "Finance adds up revenue, occupancy and balances; download them as CSV.",
      },
    ],
  ),
  chapter(
    { id: "pocket", moment: "sunset", hour: "19:30", ms: 9400 },
    {
      eyebrow: "Siempre contigo",
      title: "CALA va *en tu bolsillo.*",
      lead: "Instálala como app y entérate de todo, estés donde estés.",
    },
    {
      eyebrow: "Always with you",
      title: "CALA fits *in your pocket.*",
      lead: "Install it as an app and stay on top of everything, wherever you are.",
    },
    [
      {
        icon: "download",
        at: [0.5, 2.8],
        es: "Desde tu navegador: Compartir → «Añadir a pantalla de inicio» o «Instalar».",
        en: "From your browser: Share → «Add to Home Screen» or «Install».",
      },
      {
        icon: "notification",
        at: [2.8, 5.8],
        es: "Activa los avisos en la campana: reservas, llegadas y tareas.",
        en: "Turn on alerts in the bell: bookings, arrivals and tasks.",
      },
      {
        icon: "help",
        at: [5.8, 9.4],
        es: "¿Dudas? «Asistente CALA» tiene esta guía y cada función explicada.",
        en: "Questions? «CALA Assistant» has this guide and every feature explained.",
        touch: { es: "¿Dudas? El botón «?» tiene esta guía y cada función explicada.", en: "Questions? The «?» button has this guide and every feature explained." },
      },
    ],
  ),
  chapter(
    { id: "done", moment: "night", hour: "21:00", ms: 7000 },
    {
      eyebrow: "Todo listo",
      title: "Ahora, a operar *en calma.*",
      lead: "Ya conoces CALA. Esto es lo primero que te conviene hacer:",
    },
    {
      eyebrow: "All set",
      title: "Now, run it *with ease.*",
      lead: "You know CALA now. This is what to do first:",
    },
  ),
];

/** First tasks offered at the end, in order. */
export interface FirstStep {
  path: string;
  icon: AssetId;
  permission?: Permission;
  es: [string, string];
  en: [string, string];
}
export const firstSteps: FirstStep[] = [
  {
    path: "inventario",
    icon: "bed",
    permission: "inventory.write",
    es: ["Completa tu propiedad", "Habitaciones, horarios y tarifa"],
    en: ["Complete your property", "Rooms, check-in times and rate"],
  },
  {
    path: "canales",
    icon: "channels",
    permission: "channel.manage",
    es: ["Conecta tus calendarios", "Airbnb, Booking y los demás"],
    en: ["Connect your calendars", "Airbnb, Booking and the rest"],
  },
  {
    path: "equipo",
    icon: "team",
    permission: "team.manage",
    es: ["Invita a tu equipo", "Cada quien con su propio acceso"],
    en: ["Invite your team", "Everyone with their own access"],
  },
  {
    path: "calendario",
    icon: "calendar",
    permission: "reservation.read",
    es: ["Abre el calendario", "Mira quién llega y quién sale"],
    en: ["Open the calendar", "See who arrives and who leaves"],
  },
  {
    path: "limpieza",
    icon: "housekeeping",
    es: ["Revisa las tareas de hoy", "Lo que toca limpiar y arreglar"],
    en: ["Check today's tasks", "What needs cleaning and fixing"],
  },
];

type Can = (permission: Permission) => boolean;
const allowed = (can: Can) => (item: { permission?: Permission }) => !item.permission || can(item.permission);

export const chaptersFor = (can: Can) =>
  chapters
    .filter(allowed(can))
    .map((c) => ({ ...c, points: c.points.filter((p) => !p.need || can(p.need)) }));
export const firstStepsFor = (can: Can) => firstSteps.filter(allowed(can)).slice(0, 3);
