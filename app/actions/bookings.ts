'use server';

import { BookingValidationError } from '@/lib/booking';
import { webCatalog, webUnavailable } from '@/lib/web-booking';

/** Nights that cannot be booked for a space (stays, blocks and closed days in CALA). */
export async function getApartmentBookings(apartmentId: string) {
  try {
    return { bookings: await webUnavailable(apartmentId) };
  } catch (error) {
    if (error instanceof BookingValidationError) return { error: error.message };
    console.error(`Error fetching availability for ${apartmentId}:`, error);
    return { error: 'Failed to fetch bookings' };
  }
}

/** Spaces of the booking modal with their base and nightly prices, from CALA. */
export async function getUnits() {
  try {
    return { units: await webCatalog() };
  } catch (error) {
    console.error('Error fetching units:', error);
    return { error: 'Failed to fetch units' };
  }
}
