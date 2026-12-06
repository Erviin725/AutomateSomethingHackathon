// Fictional hotel information (demo only). Seeded into the hotel_info table at startup
// when a key is missing; edit the table (or PUT /api/admin/hotel-info) to change values.
// The AI agents answer ONLY from these rows.

export const HOTEL_INFO_SEED = [
  { key: 'hotel_name', label: 'Hotel name', value: 'Hotel Premium' },
  { key: 'address', label: 'Address', value: 'Bulevar Premium 12, 1000 Skopje, North Macedonia. City-centre location.' },
  { key: 'check_in_time', label: 'Check-in time', value: 'From 14:00. Early check-in is possible on request, subject to availability.' },
  { key: 'check_out_time', label: 'Check-out time', value: 'Until 11:00. Late check-out can be requested at reception, subject to availability.' },
  { key: 'reception_hours', label: 'Reception hours', value: 'Reception is open 24 hours a day, 7 days a week.' },
  { key: 'contact_information', label: 'Contact', value: 'Phone +389 2 555 0100, email reception@hotelpremium.example' },
  { key: 'breakfast_hours', label: 'Breakfast hours', value: '07:00 to 10:30 on weekdays, 07:30 to 11:00 on weekends.' },
  { key: 'breakfast_information', label: 'Breakfast', value: 'A buffet breakfast is included in every room rate: local cheeses, fresh pastries, eggs cooked to order, fruit, coffee and tea. Vegetarian options are available; please tell reception about allergies.' },
  { key: 'wifi_information', label: 'Wi-Fi', value: 'Free high-speed Wi-Fi in all rooms and public areas. Network name: HotelPremium-Guest. The password is printed on your key card holder.' },
  { key: 'parking_information', label: 'Parking', value: 'Free on-site parking for hotel guests, 10 spaces, first come first served. No reservation needed.' },
  { key: 'policy_payment', label: 'Payment', value: 'All payments are made at reception. We accept cash (EUR and MKD) and major debit and credit cards. No online payment is taken.' },
  { key: 'policy_cancellation', label: 'Cancellation and changes', value: 'Free cancellation up to 24 hours before arrival (check-in is at 14:00). Later cancellations and no-shows are charged one night. Guests can cancel through our website chat or phone assistant with their reservation number and booking email, or by contacting reception. Changes to a booking are handled by reception by phone or email.' },
  { key: 'policy_children', label: 'Children', value: 'Children are welcome. Every child counts as a guest toward the room maximum, except babies under 2 in a free baby cot, which is available on request.' },
  { key: 'policy_pets', label: 'Pets', value: 'Pets are not allowed, with the exception of assistance dogs.' },
  { key: 'policy_smoking', label: 'Smoking', value: 'All rooms, balconies and indoor areas are non-smoking. Smoking is allowed only in the outdoor area by the entrance.' },
];

// Keywords used by POST /api/tools/hotel-info to pick the most relevant items for a topic.
export const HOTEL_INFO_KEYWORDS = {
  hotel_name: ['name', 'hotel'],
  address: ['address', 'location', 'located', 'where', 'directions', 'find', 'city', 'centre', 'center'],
  check_in_time: ['check', 'checkin', 'arrive', 'arrival', 'early', 'time'],
  check_out_time: ['check', 'checkout', 'leave', 'departure', 'late', 'time'],
  reception_hours: ['reception', 'desk', 'open', 'hours', 'night', '24'],
  contact_information: ['contact', 'phone', 'email', 'call', 'number', 'reception', 'reach'],
  breakfast_hours: ['breakfast', 'morning', 'food', 'eat', 'meal'],
  breakfast_information: ['breakfast', 'food', 'eat', 'meal', 'vegetarian', 'vegan', 'allergy', 'allergies', 'included'],
  wifi_information: ['wifi', 'wi', 'internet', 'wireless', 'network', 'password', 'online'],
  parking_information: ['parking', 'park', 'car', 'garage', 'vehicle'],
  policy_payment: ['pay', 'payment', 'card', 'cash', 'credit', 'debit', 'deposit', 'money', 'currency'],
  policy_cancellation: ['cancel', 'cancellation', 'refund', 'change', 'modify', 'policy', 'policies'],
  policy_children: ['child', 'children', 'kid', 'kids', 'baby', 'cot', 'crib', 'family', 'infant'],
  policy_pets: ['pet', 'pets', 'dog', 'dogs', 'cat', 'cats', 'animal', 'animals'],
  policy_smoking: ['smoke', 'smoking', 'cigarette', 'cigarettes', 'vape', 'policy', 'policies'],
};
