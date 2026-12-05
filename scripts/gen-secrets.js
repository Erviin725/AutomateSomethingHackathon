// Prints fresh random values for the secrets. Paste them into Replit Secrets AND the
// Deployment's secrets. ADMIN_PASSWORD is yours to choose; a random one is suggested.

import crypto from 'node:crypto';

const rand = (bytes) => crypto.randomBytes(bytes).toString('base64url');
console.log(`ADMIN_PASSWORD=${rand(12)}`);
console.log(`SESSION_SECRET=${rand(32)}`);
console.log(`SERVICE_KEY_CHAT=${rand(24)}`);
console.log(`SERVICE_KEY_VOICE=${rand(24)}`);
console.log(`EXPORT_KEY=${rand(24)}`);
console.log('# Also used later in n8n/ElevenLabs only (not a Replit secret):');
console.log(`N8N_VOICE_WEBHOOK_SECRET=${rand(24)}`);
