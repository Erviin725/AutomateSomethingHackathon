// Fixed hotel catalogue: room types and the 12 rooms. Prices here are only the initial
// seed; the authoritative nightly price is the `price_per_night` column in the rooms table.

export const ROOM_TYPES = [
  {
    code: 'DOUBLE_STANDARD_BALCONY',
    name: 'Double Standard Balcony',
    max_guests: 2,
    price_per_night: 75,
    rooms: ['101', '102', '103'],
    description: 'Bright double room with a private balcony overlooking the city.',
    image_url: '/img/rooms/double-standard-balcony.jpg',
  },
  {
    code: 'DOUBLE_STANDARD',
    name: 'Double Standard',
    max_guests: 2,
    price_per_night: 65,
    rooms: ['104', '105', '106'],
    description: 'Comfortable double room with a queen-size bed and a work desk.',
    image_url: '/img/rooms/double-standard.jpg',
  },
  {
    code: 'DOUBLE_BUSINESS_ECONOMY',
    name: 'Double Business Economy',
    max_guests: 2,
    price_per_night: 55,
    rooms: ['201', '202', '203'],
    description: 'Compact, practical double room for short business stays.',
    image_url: '/img/rooms/double-business-economy.jpg',
  },
  {
    code: 'SINGLE_BUSINESS_ECONOMY',
    name: 'Single Business Economy',
    max_guests: 1,
    price_per_night: 40,
    rooms: ['204', '205', '206'],
    description: 'Quiet single room with everything a solo traveller needs.',
    image_url: '/img/rooms/single-business-economy.jpg',
  },
];

export const ROOM_TYPE_BY_CODE = Object.fromEntries(ROOM_TYPES.map((t) => [t.code, t]));
export const MAX_GUESTS_ANY_TYPE = Math.max(...ROOM_TYPES.map((t) => t.max_guests));
export const SOURCES = ['WEBSITE', 'AI_CHAT', 'AI_VOICE', 'ADMIN'];

function normalizeKey(input) {
  return String(input)
    .toUpperCase()
    .replace(/[^A-Z]+/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_ROOMS?$/, '');
}

const LOOKUP = new Map();
for (const t of ROOM_TYPES) {
  LOOKUP.set(normalizeKey(t.code), t.code);
  LOOKUP.set(normalizeKey(t.name), t.code);
}

/** Returns the room type code for a code or display name, or null. Exact matches only. */
export function normalizeRoomType(input) {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  return LOOKUP.get(normalizeKey(input)) || null;
}

export function roomTypeName(code) {
  return ROOM_TYPE_BY_CODE[code]?.name || code;
}
