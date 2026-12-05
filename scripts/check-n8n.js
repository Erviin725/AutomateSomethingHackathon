// Checks an n8n workflow file before import. With a base URL it also sends each HTTP tool's request
// to the API with sample values, built from the workflow's own expressions exactly as n8n would
// (only the AI model's choices are replaced by fixed samples).
//
//   npm run check:n8n -- n8n/WF-B-chat.json                                  structure only, prints the requests
//   npm run check:n8n -- n8n/WF-B-chat.json https://<app>.replit.app         + calls the read-only tools
//   npm run check:n8n -- n8n/WF-B-chat.json https://<app>.replit.app --book  + creates ONE test reservation
//
// The API calls need SERVICE_KEY_CHAT in the environment. --book makes a real reservation for
// "Check Script": use it locally, or on the published app only before a demo reset.

import fs from 'node:fs';
import { todayISO, addDays } from '../server/dates.js';

const args = process.argv.slice(2);
const file = args.find((a) => a.endsWith('.json'));
const base = args.find((a) => /^https?:\/\//.test(a));
const book = args.includes('--book');
if (!file) {
  console.error('Usage: npm run check:n8n -- <workflow.json> [base-url] [--book]');
  process.exit(2);
}

const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const raw = fs.readFileSync(file, 'utf8');
let wf;
try {
  wf = JSON.parse(raw);
} catch (err) {
  console.error(`✗ ${file} is not valid JSON: ${err.message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- structure
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONNECTION_TYPES = new Set(['main', 'ai_languageModel', 'ai_memory', 'ai_tool', 'ai_outputParser']);
const nodes = Array.isArray(wf.nodes) ? wf.nodes : [];
if (nodes.length === 0) fail('workflow has no nodes');
if (!wf.connections || typeof wf.connections !== 'object') fail('workflow has no connections object');

const byName = new Map();
const ids = new Set();
for (const n of nodes) {
  const label = n.name || '(unnamed)';
  if (!n.name) fail('a node has no name');
  if (byName.has(n.name)) fail(`duplicate node name "${n.name}"`);
  byName.set(n.name, n);
  if (!UUID.test(n.id || '')) fail(`${label}: id is not a UUID`);
  if (ids.has(n.id)) fail(`${label}: duplicate id`);
  ids.add(n.id);
  if (typeof n.type !== 'string' || !n.type.includes('.')) fail(`${label}: missing type`);
  if (typeof n.typeVersion !== 'number') fail(`${label}: typeVersion must be a number`);
  if (!Array.isArray(n.position) || n.position.length !== 2) fail(`${label}: position must be [x, y]`);
  if (!n.parameters || typeof n.parameters !== 'object') fail(`${label}: missing parameters`);
  for (const [credType, cred] of Object.entries(n.credentials || {})) {
    if (cred && cred.id) fail(`${label}: credential "${credType}" contains an ID. Use named placeholders only.`);
  }
}

// Nothing secret-looking may be committed in a workflow file.
const SECRET_PATTERNS = [/sk-ant-[A-Za-z0-9_-]{10,}/, /\bsk-[A-Za-z0-9]{20,}/, /local-(chat|voice|export)-key/, /X-Service-Key"\s*,\s*"value"\s*:\s*"[^"=]/];
for (const p of SECRET_PATTERNS) if (p.test(raw)) fail(`file contains something that looks like a secret (${p})`);

// Expressions: balanced {{ }}.
function walk(value, pathLabel, visit) {
  if (typeof value === 'string') visit(value, pathLabel);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${pathLabel}[${i}]`, visit));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${pathLabel}.${k}`, visit);
}
for (const n of nodes) {
  walk(n.parameters, n.name, (s, where) => {
    if (!s.startsWith('=')) return;
    const open = (s.match(/\{\{/g) || []).length;
    const close = (s.match(/\}\}/g) || []).length;
    if (open !== close) fail(`${where}: unbalanced {{ }} in expression`);
  });
}

// Connections.
const incoming = new Map(); // target name -> { type: count }
const outgoing = new Set();
for (const [source, byType] of Object.entries(wf.connections || {})) {
  if (!byName.has(source)) fail(`connection from unknown node "${source}"`);
  for (const [type, outputs] of Object.entries(byType)) {
    if (!CONNECTION_TYPES.has(type)) fail(`${source}: unknown connection type "${type}"`);
    for (const output of outputs) {
      for (const c of output || []) {
        if (!byName.has(c.node)) fail(`${source} → unknown node "${c.node}"`);
        if (c.type !== type) fail(`${source} → ${c.node}: connection type ${c.type} under ${type}`);
        const counts = incoming.get(c.node) || {};
        counts[type] = (counts[type] || 0) + 1;
        incoming.set(c.node, counts);
        outgoing.add(source);
      }
    }
  }
}
for (const n of nodes) {
  const isSubNode = n.type.includes('.lmChat') || n.type.includes('.memory') || /Tool$/.test(n.type);
  if (isSubNode && !outgoing.has(n.name)) fail(`${n.name}: sub-node is not connected to an agent`);
  if (n.type === '@n8n/n8n-nodes-langchain.agent') {
    const c = incoming.get(n.name) || {};
    if ((c.ai_languageModel || 0) !== 1 && !n.parameters.needsFallback) fail(`${n.name}: needs exactly 1 chat model (has ${c.ai_languageModel || 0})`);
    if ((c.ai_memory || 0) > 1) fail(`${n.name}: more than 1 memory`);
    if (!c.ai_tool) warn(`${n.name}: no tools connected`);
    if (!c.main) fail(`${n.name}: nothing feeds its main input`);
  }
}

// Report the node list and anything the team must fill in.
console.log(`\n${wf.name || file}`);
console.log(`${nodes.length} nodes:`);
for (const n of nodes) console.log(`  ${n.name.padEnd(30)} ${n.type} v${n.typeVersion}`);
const trigger = nodes.find((n) => n.type === '@n8n/n8n-nodes-langchain.chatTrigger');
if (trigger) {
  if (!UUID.test(trigger.webhookId || '')) fail(`${trigger.name}: missing webhookId`);
  console.log(`\nHosted chat path after publishing: /webhook/${trigger.webhookId}/chat`);
  if (!trigger.parameters.public || trigger.parameters.mode !== 'hostedChat') fail(`${trigger.name}: must be public, mode hostedChat`);
}
const config = byName.get('Config');
const configuredBase = config?.parameters?.assignments?.assignments?.find((a) => a.name === 'base_url')?.value;
if (!config) warn('no "Config" node with base_url');
else if (/YOUR-APP-NAME/.test(configuredBase || '')) console.log('Config.base_url is still the placeholder. Set it in n8n after import (expected in the repo).');
const credsNeeded = nodes.filter((n) => n.notes && /Credential/i.test(n.notes)).map((n) => `  ${n.name}: ${n.notes}`);
if (credsNeeded.length) console.log(`\nCredentials to select after import:\n${credsNeeded.join('\n')}`);

// ---------------------------------------------------------------- tool requests
const tools = nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequestTool');
const checkIn = addDays(todayISO(), 200);
const SAMPLES = {
  check_availability: { check_in: checkIn, check_out: addDays(checkIn, 2), number_of_guests: 2 },
  get_hotel_information: { topic: 'breakfast' },
  create_reservation: {
    room_type: 'Double Standard', check_in: checkIn, check_out: addDays(checkIn, 2), number_of_guests: 2,
    guest_name: 'Check Script', guest_email: 'check-script@example.com', guest_phone: '+389 70 000 000',
  },
};
const nodeData = {
  Config: { base_url: base || 'https://YOUR-APP-NAME.replit.app' },
  [trigger?.name || 'When chat message received']: { sessionId: `check-script-${Date.now()}`, chatInput: 'hello' },
};
const $ = (name) => {
  if (!(name in nodeData)) throw new Error(`expression references node "${name}", which the check script doesn't simulate`);
  return { first: () => ({ json: nodeData[name] }), item: { json: nodeData[name] } };
};

function evaluate(template, toolName) {
  if (typeof template !== 'string' || !template.startsWith('=')) return template;
  const $fromAI = (key, _desc, type = 'string', defaultValue) => {
    const sample = SAMPLES[toolName]?.[key];
    if (sample !== undefined) return sample;
    if (defaultValue !== undefined) return defaultValue; // the model left an optional field out
    throw new Error(`no sample value for $fromAI('${key}') in ${toolName}`);
  };
  const run = (expr) => new Function('$', '$fromAI', `return (${expr});`)($, $fromAI);
  const body = template.slice(1);
  const whole = body.match(/^\{\{([\s\S]*)\}\}$/);
  if (whole && !whole[1].includes('{{')) return run(whole[1]); // keeps numbers as numbers, like n8n
  return body.replace(/\{\{([\s\S]*?)\}\}/g, (_, expr) => String(run(expr)));
}

const requests = [];
for (const t of tools) {
  const p = t.parameters;
  if (!p.toolDescription) fail(`${t.name}: no toolDescription`);
  if (p.authentication !== 'genericCredentialType' || p.genericAuthType !== 'httpHeaderAuth') fail(`${t.name}: must use Header Auth credentials`);
  try {
    const url = evaluate(p.url, t.name);
    const bodyObj = {};
    for (const { name, value } of p.bodyParameters?.parameters || []) bodyObj[name] = evaluate(value, t.name);
    requests.push({ tool: t.name, method: p.method || 'GET', url, body: bodyObj });
  } catch (err) {
    fail(`${t.name}: ${err.message}`);
  }
}

if (requests.length) {
  console.log('\nRequests n8n will send (model choices replaced by samples):');
  for (const r of requests) console.log(`  ${r.tool}: ${r.method} ${r.url}\n    ${JSON.stringify(r.body)}`);
}

async function send(r) {
  const res = await fetch(r.url, {
    method: r.method,
    headers: { 'Content-Type': 'application/json', 'X-Service-Key': process.env.SERVICE_KEY_CHAT || '' },
    body: JSON.stringify(r.body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

if (base && errors.length === 0) {
  if (!process.env.SERVICE_KEY_CHAT) fail('SERVICE_KEY_CHAT is not set, so the tool calls cannot be tested');
  else {
    console.log(`\nCalling ${base} …`);
    for (const r of requests) {
      if (r.tool === 'create_reservation' && !book) {
        console.log('  create_reservation: skipped (add --book to create one test reservation)');
        continue;
      }
      const res = await send(r);
      const line = res.json?.summary || res.json?.message || (res.json?.matched ? `${res.json.matched.length} matched item(s)` : res.text.slice(0, 120));
      console.log(`  ${res.status === 200 && res.json?.ok ? '✓' : '✗'} ${r.tool}: HTTP ${res.status}, ok=${res.json?.ok} · ${line}`);
      if (res.status !== 200 || !res.json || res.json.ok !== true) fail(`${r.tool}: expected HTTP 200 with ok:true`);
      if (r.tool === 'create_reservation' && res.json?.ok) {
        const again = await send(r);
        const same = again.json?.reservation?.reservation_id === res.json.reservation.reservation_id && again.json?.idempotent_replay === true;
        console.log(`  ${same ? '✓' : '✗'} create_reservation sent twice: ${same ? `same reservation ${res.json.reservation.reservation_id}, no second booking` : 'NOT idempotent'}`);
        if (!same) fail('create_reservation retry was not idempotent');
      }
    }
  }
}

for (const w of warnings) console.log(`! ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log(`\n✓ ${file} passed the checks`);
