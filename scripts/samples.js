// Sample tool arguments used by check-n8n.js and check-voice.js in place of the AI model's choices.
// The dates are 200 days ahead, away from the demo range and the smoke test's window.

import { todayISO, addDays } from '../server/dates.js';

const checkIn = addDays(todayISO(), 200);

export const SAMPLES = {
  check_availability: { check_in: checkIn, check_out: addDays(checkIn, 2), number_of_guests: 2 },
  get_hotel_information: { topic: 'breakfast' },
  create_reservation: {
    room_type: 'Double Standard', check_in: checkIn, check_out: addDays(checkIn, 2), number_of_guests: 2,
    guest_name: 'Check Script', guest_email: 'check-script@example.com', guest_phone: '+389 70 000 000',
  },
  // An ID that never exists: the check expects NOT_FOUND, so it never cancels a real booking.
  cancel_reservation: { reservation_id: 'HP-0', guest_email: 'check-script@example.com' },
};
