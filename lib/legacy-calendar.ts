import ical, { ICalCalendarMethod } from 'ical-generator';
import { webCalendar } from '@/lib/web-booking';

/**
 * The calendar URLs the old admin gave to Airbnb and Booking
 * (/api/ical/export/<space>, /api/ical/<space>) keep working: CALA's feed of
 * that space, which leaves out every OTA's own imported events (no echo).
 */
export async function legacyCalendarResponse(listing: string) {
  let feed;
  try {
    feed = await webCalendar(listing.toLowerCase());
  } catch (error) {
    if (/LISTING_NOT_FOUND|NOT_FOUND/.test(error instanceof Error ? error.message : String(error))) {
      return new Response('Unit not found', { status: 404 });
    }
    console.error('Error generating iCal:', error);
    return new Response('Internal Server Error', { status: 500 });
  }

  const cal = ical({
    name: `Casa Amapa - ${feed.name}`,
    prodId: { company: 'CasaAmapa', product: 'Calendar', language: 'EN' },
    timezone: 'America/Mexico_City',
    scale: 'GREGORIAN',
    method: ICalCalendarMethod.PUBLISH,
  });
  const events = feed.events.filter((event) => event.exportable && !event.cancelled);
  for (const event of events) {
    cal.createEvent({
      id: event.uid,
      start: new Date(`${event.arrival}T12:00:00Z`),
      end: new Date(`${event.departure}T12:00:00Z`),
      allDay: true,
      summary: 'Reservado',
    });
  }
  // Strict parsers such as Airbnb's reject a calendar without events.
  if (events.length === 0) {
    cal.createEvent({
      id: `sync-init-${listing}@casaamapa.com`,
      start: new Date(Date.UTC(2020, 0, 1, 12)),
      end: new Date(Date.UTC(2020, 0, 2, 12)),
      allDay: true,
      summary: 'Sincronización de Calendario',
    });
  }

  const body = cal.toString();
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${listing}-calendar.ics"`,
      'Cache-Control': 'no-cache, no-store, max-age=0, must-revalidate',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    },
  });
}
