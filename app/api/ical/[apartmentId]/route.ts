import { legacyCalendarResponse } from '@/lib/legacy-calendar';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ apartmentId: string }> }) {
  return legacyCalendarResponse((await params).apartmentId);
}
