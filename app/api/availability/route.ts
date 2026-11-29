import { NextResponse } from 'next/server';
import { BookingValidationError } from '@/lib/booking';
import { webUnavailable } from '@/lib/web-booking';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const apartmentId = new URL(request.url).searchParams.get('apartmentId');
  if (!apartmentId) return NextResponse.json({ error: 'apartmentId is required' }, { status: 400 });

  try {
    const ranges = await webUnavailable(apartmentId);
    const disabledRanges = ranges.map((range) => ({
      from: new Date(`${range.checkIn}T00:00:00Z`).toISOString(),
      to: new Date(`${range.checkOut}T00:00:00Z`).toISOString(),
    }));
    return NextResponse.json({ disabledRanges }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  } catch (error) {
    if (error instanceof BookingValidationError) return NextResponse.json({ error: 'Unit not found' }, { status: 404 });
    console.error('Error fetching availability:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
