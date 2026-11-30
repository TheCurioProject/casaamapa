import { test, expect } from "vitest";
import { bookedEvents, calendarIdentity, closingEvents, parseOtaCalendar, providerForUrl } from "@/lib/cala/connectors/ical-feed";
import { matchReservation, parseInbound } from "@/lib/cala/connectors/mail-parse";
import { isOtaNotice, otaGuestMessage } from "@/lib/cala/connectors/ota-text";
import { providerForSource } from "@/cala/domain/messaging/ota";

const airbnbFeed = [
  "BEGIN:VCALENDAR",
  "PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN",
  "BEGIN:VEVENT",
  "DTEND;VALUE=DATE:20270105",
  "DTSTART;VALUE=DATE:20270102",
  "UID:1418fb94e984-9b2a@airbnb.com",
  "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de",
  " tails/HMABC12345",
  "SUMMARY:Reserved",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART:20270110T150000Z",
  "UID:timed@booking",
  "SUMMARY:CLOSED - Not available",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20270201",
  "DTEND;VALUE=DATE:20270203",
  "UID:abc@cala.local",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("OTA calendar reader accepts all-day and timed events and skips CALA echoes", () => {
  expect(parseOtaCalendar(airbnbFeed)).toEqual([
    { uid: "1418fb94e984-9b2a@airbnb.com", arrival: "2027-01-02", departure: "2027-01-05", cancelled: false, summary: "Reserved", kind: "reservation", confirmed: true },
    { uid: "timed@booking", arrival: "2027-01-10", departure: "2027-01-11", cancelled: false, summary: "CLOSED - Not available", kind: "reservation", confirmed: false },
  ]);
  expect(() => parseOtaCalendar("BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270101\nRRULE:FREQ=WEEKLY\nEND:VEVENT\nEND:VCALENDAR")).toThrow();
  expect(() => parseOtaCalendar("BEGIN:VCALENDAR\nBEGIN:VEVENT")).toThrow();
});

test("Airbnb availability marks are never treated as bookings", () => {
  // Real feed shape of a whole-house listing: one booking and several
  // "Airbnb (Not available)" ranges that only mirror rooms taken elsewhere.
  const feed = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20261227",
    "DTEND;VALUE=DATE:20261230",
    "SUMMARY:Reserved",
    "UID:1418fb94e984-183c@airbnb.com",
    "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de",
    " tails/HM39AET5Q4\\nPhone Number (Last 4 Digits): 0000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270109",
    "DTEND;VALUE=DATE:20270401",
    "SUMMARY:Airbnb (Not available)",
    "UID:7f662ec65913-1e94@airbnb.com",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270410",
    "DTEND;VALUE=DATE:20270418",
    "SUMMARY:Jane Doe (HMXYZ)",
    "UID:legacy-format@airbnb.com",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = parseOtaCalendar(feed);
  expect(events.map((e) => e.kind)).toEqual(["reservation", "unavailable", "reservation"]);
  expect(bookedEvents(events).map((e) => e.arrival)).toEqual(["2026-12-27", "2027-04-10"]);
  // Other OTAs use "not available" for real bookings: they must keep blocking.
  const booking = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270101\nDTEND;VALUE=DATE:20270103\nUID:x@booking.com\nSUMMARY:CLOSED - Not available\nEND:VEVENT\nEND:VCALENDAR";
  expect(bookedEvents(parseOtaCalendar(booking))).toHaveLength(1);
  // Casa Amapa closes Airbnb's "Not available" periods too, as its old admin did.
  expect(closingEvents(events).map((e) => e.arrival)).toEqual(["2026-12-27", "2027-01-09", "2027-04-10"]);
});

test("the same OTA calendar is recognised across country domains", () => {
  expect(calendarIdentity("https://www.airbnb.mx/calendar/ical/123.ics?t=abc")).toBe(
    calendarIdentity("webcal://www.airbnb.com/calendar/ical/123.ics?t=abc"),
  );
  expect(calendarIdentity("https://www.airbnb.com/calendar/ical/124.ics?t=abc")).not.toBe(
    calendarIdentity("https://www.airbnb.com/calendar/ical/123.ics?t=abc"),
  );
  expect(calendarIdentity("https://example.com/a.ics/")).toBe(calendarIdentity("https://example.com/a.ics"));
});

test("calendar URLs are attributed to their OTA", () => {
  expect(providerForUrl("https://www.airbnb.mx/calendar/ical/123.ics?s=1")).toBe("airbnb");
  expect(providerForUrl("https://ical.booking.com/v1/export?t=abc")).toBe("booking");
  expect(providerForUrl("https://www.vrbo.com/icalendar/x.ics")).toBe("vrbo");
  expect(providerForUrl("https://calendar.google.com/x.ics")).toBeNull();
});

test("an auto-forwarded Airbnb message keeps the relay reply address and the guest", () => {
  const parsed = parseInbound({
    from: "Ana via Airbnb <express@airbnb.com>",
    replyTo: ["4f1c2a9b@reply.airbnb.com"],
    subject: "RE: Reserva en Casa Caballo para 2–5 ene 2027",
    text: "Hola, ¿a qué hora podemos llegar?\n\nResponder\nhttps://www.airbnb.com/messaging/1\nAirbnb, Inc. 888 Brannan St",
    html: '<a href="https://www.airbnb.com/hosting/inbox/folder/all/thread/123?c=x&amp;euid=1">Responder</a>',
  });
  expect(parsed).toMatchObject({
    kind: "message",
    provider: "airbnb",
    replyTo: "4f1c2a9b@reply.airbnb.com",
    guestName: "Ana",
    body: "Hola, ¿a qué hora podemos llegar?",
    threadUrl: "https://www.airbnb.com/hosting/inbox/folder/all/thread/123",
  });
});

test("an Airbnb inquiry notice shows only the guest's words and name", () => {
  const text = [
    "%opentrack%",
    "",
    "INQUIRY FOR 6 ROOMS/BREAKFAST/OCEANVIEW/POOL/2 FULL KITCHENS, DEC 16–18",
    "",
    "For your protection and safety, always communicate through Airbnb",
    "[https://www.airbnb.ca/help/article/209?c=.pi80.pkTUVTU0FHSU5HX05FV19NRVNTQUdFX0VNQUlMX0RJR0VTVA%3D%",
    "3D&euid=ff703546-7169-fa28-23ff-efd0bdfff36b].",
    "",
    "ERICK",
    "",
    "Booker",
    "",
    "Hello test v2",
    "",
    "Can we arrive early?",
    "",
    "Review inquiry",
    "[https://www.airbnb.ca/hosting/thread/2737368744?thread_type=home_booking&c=abc]",
    "",
    "6 rooms/breakfast/oceanview/pool/2 full kitchens",
    "Dec 16 – 18, 2026 · 1 guest",
    "Airbnb Ireland UC, 8 Hanover Quay",
  ].join("\n");
  const parsed = parseInbound({
    from: "Airbnb <automated@airbnb.com>",
    replyTo: ["4-abc123@reply.airbnb.com"],
    subject: "Inquiry for 6 rooms/breakfast/oceanview/pool/2 full kitchens for Dec 16 – 18, 2026",
    text,
    html: null,
  });
  expect(parsed).toMatchObject({
    kind: "message",
    provider: "airbnb",
    guestName: "Erick",
    body: "Hello test v2\n\nCan we arrive early?",
    replyTo: "4-abc123@reply.airbnb.com",
    threadUrl: "https://www.airbnb.ca/hosting/thread/2737368744",
  });
  expect(otaGuestMessage("%opentrack%\nMARÍA JOSÉ\nGuest\nHola\nReply")).toEqual({ guestName: "María José", message: "Hola" });
});

test("Airbnb security and marketing e-mails never become guest messages", () => {
  const notice = "%opentrack%\n\nDID YOU LOG IN FROM A NEW DEVICE?\n\nWe noticed your Airbnb account was accessed from a new device.\n\nSecure your account [https://www.airbnb.ca/account-settings]";
  expect(parseInbound({ from: "Airbnb <automated@airbnb.com>", replyTo: null, subject: "Did you log in from a new device?", text: notice, html: null })).toMatchObject({ kind: "other", provider: "airbnb" });
  expect(isOtaNotice(notice)).toBe(true);
  expect(isOtaNotice("Hello, can we arrive early?")).toBe(false);
});

test("Gmail forwarding confirmations, bounces and unrelated mail are classified", () => {
  const forwarding = parseInbound({
    from: "Gmail Team <forwarding-noreply@google.com>",
    replyTo: null,
    subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from host@gmail.com",
    text: "Confirmation code: 123456789\nTo allow host@gmail.com to automatically forward mail to your address, please click the link below:\nhttps://mail-settings.google.com/mail/vf-%5BANGjdJ-abc%5D-xyz",
    html: null,
  });
  expect(forwarding.kind).toBe("forwarding");
  expect(JSON.parse(forwarding.summary)).toEqual({ code: "123456789", link: "https://mail-settings.google.com/mail/vf-%5BANGjdJ-abc%5D-xyz" });
  expect(parseInbound({ from: "MAILER-DAEMON@amazonses.com", replyTo: null, subject: "Undeliverable", text: "x@reply.airbnb.com rejected", html: null })).toMatchObject({ kind: "bounce", replyTo: "x@reply.airbnb.com" });
  expect(parseInbound({ from: "Tienda <ofertas@tienda.com>", replyTo: null, subject: "Promo", text: "hola", html: null }).kind).toBe("other");
});

test("a hand-forwarded Booking.com message is still recognised and matched", () => {
  const parsed = parseInbound({
    from: "Host <host@gmail.com>",
    replyTo: null,
    subject: "Fwd: Mensaje de Luis García sobre su reserva",
    text: "---------- Forwarded message ---------\nFrom: Luis García via Booking.com <987654@mchat.booking.com>\nDate: Mon\nSubject: Mensaje\n\n¿Tienen estacionamiento?\nNúmero de reserva: 4123456789",
    html: null,
  });
  expect(parsed).toMatchObject({ kind: "message", provider: "booking", replyTo: "987654@mchat.booking.com", externalCode: "4123456789" });
  expect(parsed.body).toBe("¿Tienen estacionamiento?\nNúmero de reserva: 4123456789");
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const reservations = [
    { id: "r1", code: "SMO-1", source: "booking", guest: "Luis Garcia", arrival: future, departure: future },
    { id: "r2", code: "SMO-2", source: "airbnb", guest: "Luis Pérez", arrival: future, departure: future },
  ];
  expect(matchReservation({ ...parsed, externalCode: null, guestName: "Luis García" }, reservations, providerForSource)).toBe("r1");
});

test("an Airbnb inquiry forwarded without its sender is read from its links (Spanish layout)", () => {
  const link = "https://www.airbnb.mx/hosting/thread/2746162869?thread_type=home_booking&c=.pi80&euid=3d12";
  const text = [
    "[image: Airbnb]",
    "<https://www.airbnb.mx/?src_section=BOOKING_EMAIL_HEADER>",
    "Responde a la solicitud de Erick",
    "",
    "Erick",
    `<${link}>`,
    "",
    "Identidad verificada",
    "",
    "Chacala, México",
    "",
    "Hola!, test 01.",
    "¿Tienen estacionamiento?",
    "Preaprobar o rechazarPreaprobar o rechazar",
    `<${link}>`,
    "Casa Amapa, Departamento Agua",
  ].join("\n");
  const parsed = parseInbound({ from: "admin.casaamapa@gmail.com", replyTo: null, subject: "Fwd: Consulta sobre Casa Amapa", text, html: null });
  expect(parsed).toMatchObject({
    kind: "message",
    provider: "airbnb",
    guestName: "Erick",
    body: "Hola!, test 01.\n¿Tienen estacionamiento?",
    threadUrl: "https://www.airbnb.mx/hosting/thread/2746162869",
  });
  // A short message that looks like «Place, Country» is still the guest's words.
  expect(otaGuestMessage("Reply to Ana\n\nAna\n\nHola, gracias\nPre-approve")).toEqual({ guestName: "Ana", message: "Hola, gracias" });
  // An e-mail that only mentions Airbnb in passing is not a guest message.
  expect(parseInbound({ from: "amigo@gmail.com", replyTo: null, subject: "Mira", text: "https://www.airbnb.mx/rooms/1", html: null }).kind).toBe("other");
});
