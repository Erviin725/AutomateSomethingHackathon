// Plays the part of ElevenLabs. Reads the tool configs in elevenlabs/tools/, builds each request body
// the way ElevenLabs would (conversation_id from the dynamic variable, other fields from samples),
// and sends it with the same header ElevenLabs uses. It also checks that a wrong secret is rejected.
//
// Through n8n (WF-A must be published; uses the production webhook URLs):
//   $env:N8N_VOICE_WEBHOOK_SECRET="<value>"; npm run check:voice -- https://<instance>.app.n8n.cloud/webhook/hotel-premium
// Plan B, straight to Replit (what the tools use if you repoint them away from n8n):
//   $env:SERVICE_KEY_VOICE="<value>"; npm run check:voice -- https://<app>.replit.app/api/tools
//
// Add --book to also create ONE test reservation for "Check Script" (sent twice to prove there is no
// double booking). Reset the demo data afterwards.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES } from './samples.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) || '').replace(/\/+$/, '');
const book = args.includes('--book');
const direct = /\/api\/tools$/.test(base);
const header = direct
  ? { name: 'X-Service-Key', env: 'SERVICE_KEY_VOICE' }
  : { name: 'X-Webhook-Secret', env: 'N8N_VOICE_WEBHOOK_SECRET' };

const errors = [];
const fail = (msg) => errors.push(msg);

// ---------------------------------------------------------------- tool configs
const dir = path.join(root, 'elevenlabs', 'tools');
const tools = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).tool_config);
const conversationId = `conv_check_${Date.now()}`;

function buildBody(tool) {
  const schema = tool.api_schema.request_body_schema;
  const body = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    const sources = ['description', 'dynamic_variable', 'constant_value', 'is_omitted'].filter((k) => prop[k] !== undefined);
    if (sources.length !== 1) fail(`${tool.name}.${key}: needs exactly one of description / dynamic_variable / constant_value (has ${sources.join(', ') || 'none'})`);
    if (prop.dynamic_variable === 'system__conversation_id') body[key] = conversationId;
    else if (prop.dynamic_variable) fail(`${tool.name}.${key}: unexpected dynamic variable ${prop.dynamic_variable}`);
    else if (prop.constant_value !== undefined) body[key] = prop.constant_value;
    else if (SAMPLES[tool.name]?.[key] !== undefined) body[key] = SAMPLES[tool.name][key];
    if (prop.enum && body[key] !== undefined && !prop.enum.includes(body[key])) fail(`${tool.name}.${key}: sample "${body[key]}" is not in its enum`);
  }
  for (const key of schema.required || []) {
    if (!schema.properties[key]) fail(`${tool.name}: required "${key}" has no property`);
    if (body[key] === undefined) fail(`${tool.name}: no sample for required "${key}"`);
  }
  if (tool.response_timeout_secs < 5 || tool.response_timeout_secs > 300) fail(`${tool.name}: response_timeout_secs out of range`);
  return body;
}

const requests = tools.map((tool) => ({
  tool: tool.name,
  endpoint: tool.api_schema.url.split('/').pop(),
  body: buildBody(tool),
}));

console.log(`\nElevenLabs tool configs (${tools.length}):`);
for (const r of requests) console.log(`  ${r.tool.padEnd(22)} POST …/${r.endpoint}\n    ${JSON.stringify(r.body)}`);

// ---------------------------------------------------------------- live calls
async function post(endpoint, body, secret) {
  const t0 = Date.now();
  const res = await fetch(`${base}/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [header.name]: secret },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, ms: Date.now() - t0 };
}

if (base && errors.length === 0) {
  const secret = process.env[header.env];
  if (!secret) fail(`${header.env} is not set`);
  else {
    console.log(`\nCalling ${base} ${direct ? '(Plan B: straight to Replit)' : '(through n8n)'} …`);
    const wrong = await post(requests[0].endpoint, requests[0].body, 'wrong-secret');
    const rejected = wrong.status === 401 || wrong.status === 403;
    console.log(`  ${rejected ? '✓' : '✗'} wrong ${header.name} is rejected: HTTP ${wrong.status}`);
    if (!rejected) fail(`a wrong ${header.name} must be rejected with 401/403, got ${wrong.status}`);

    for (const r of requests) {
      if (r.tool === 'create_reservation' && !book) {
        console.log('  create_reservation: skipped (add --book to create one test reservation)');
        continue;
      }
      const res = await post(r.endpoint, r.body, secret);
      const line = res.json?.summary || res.json?.message || (res.json?.matched ? `${res.json.matched.length} matched item(s)` : res.text.slice(0, 120));
      const good = res.status === 200 && (res.json?.ok === true
        || (r.tool === 'cancel_reservation' && res.json?.error_code === 'NOT_FOUND')); // sample ID never exists
      console.log(`  ${good ? '✓' : '✗'} ${r.tool}: HTTP ${res.status}, ok=${res.json?.ok}, ${res.ms} ms${res.ms > 3000 ? ' (over the 3 s target)' : ''} · ${line}`);
      if (!good) fail(`${r.tool}: expected HTTP 200 with ok:true`);
      if (r.tool === 'create_reservation' && good) {
        console.log(`    recorded source: ${res.json.reservation.source}`);
        if (res.json.reservation.source !== 'AI_VOICE') fail('voice bookings must be recorded as AI_VOICE (check that SERVICE_KEY_VOICE is used)');
        const again = await post(r.endpoint, r.body, secret);
        const same = again.json?.reservation?.reservation_id === res.json.reservation.reservation_id && again.json?.idempotent_replay === true;
        console.log(`  ${same ? '✓' : '✗'} create_reservation sent twice: ${same ? `same reservation ${res.json.reservation.reservation_id}, no second booking` : 'NOT idempotent'}`);
        if (!same) fail('create_reservation retry was not idempotent');
      }
    }
  }
}

if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log(base ? '\n✓ voice tools passed' : '\n✓ tool configs are consistent (add a URL to call them)');
