// Checks an n8n workflow file before import. With a base URL it also sends the requests the workflow
// would send to the Replit API, built from the workflow's own expressions exactly as n8n would.
// Only the AI model's choices (WF-B) or the ElevenLabs body (WF-A) are replaced by fixed samples.
//
//   npm run check:n8n -- n8n/WF-B-chat.json                                  structure only, prints the requests
//   npm run check:n8n -- n8n/WF-B-chat.json https://<app>.replit.app         + calls the read-only tools
//   npm run check:n8n -- n8n/WF-B-chat.json https://<app>.replit.app --book  + creates ONE test reservation
//   npm run check:n8n -- n8n/WF-A-voice-tools.json https://<app>.replit.app  same for the voice workflow
//
// The API calls need SERVICE_KEY_CHAT (WF-B) or SERVICE_KEY_VOICE (WF-A) in the environment. --book
// makes a real reservation for "Check Script": use it locally, or on the published app only before a reset.

import fs from 'node:fs';
import { TOOLS } from './build-integrations.js';
import { SAMPLES } from './samples.js';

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
const nodeData = {
  Config: { base_url: base || 'https://YOUR-APP-NAME.replit.app' },
  [trigger?.name || 'When chat message received']: { sessionId: `check-script-${Date.now()}`, chatInput: 'hello' },
};
const $ = (name) => {
  if (!(name in nodeData)) throw new Error(`expression references node "${name}", which the check script doesn't simulate`);
  return { first: () => ({ json: nodeData[name] }), item: { json: nodeData[name] } };
};

function evaluate(template, { toolName, json } = {}) {
  if (typeof template !== 'string' || !template.startsWith('=')) return template;
  const $fromAI = (key, _desc, type = 'string', defaultValue) => {
    const sample = SAMPLES[toolName]?.[key];
    if (sample !== undefined) return sample;
    if (defaultValue !== undefined) return defaultValue; // the model left an optional field out
    throw new Error(`no sample value for $fromAI('${key}') in ${toolName}`);
  };
  const run = (expr) => new Function('$', '$fromAI', '$json', `return (${expr});`)($, $fromAI, json);
  const body = template.slice(1);
  const whole = body.match(/^\{\{([\s\S]*)\}\}$/);
  if (whole && !whole[1].includes('{{')) return run(whole[1]); // keeps numbers as numbers, like n8n
  return body.replace(/\{\{([\s\S]*?)\}\}/g, (_, expr) => String(run(expr)));
}

const requests = [];

// WF-B style: HTTP Request tools attached to an AI Agent.
for (const t of tools) {
  const p = t.parameters;
  if (!p.toolDescription) fail(`${t.name}: no toolDescription`);
  if (p.authentication !== 'genericCredentialType' || p.genericAuthType !== 'httpHeaderAuth') fail(`${t.name}: must use Header Auth credentials`);
  try {
    const url = evaluate(p.url, { toolName: t.name });
    const bodyObj = {};
    for (const { name, value } of p.bodyParameters?.parameters || []) bodyObj[name] = evaluate(value, { toolName: t.name });
    requests.push({ tool: t.name, method: p.method || 'GET', url, body: bodyObj, keyEnv: 'SERVICE_KEY_CHAT' });
  } catch (err) {
    fail(`${t.name}: ${err.message}`);
  }
}

// WF-A style: Webhook → Set nodes → HTTP Request → Respond to Webhook. The webhook receives the
// body ElevenLabs sends (built here from the shared tool definitions), so this replays that path.
const toolByEndpoint = Object.fromEntries(TOOLS.map((t) => [t.endpoint, t]));
const webhooks = nodes.filter((n) => n.type === 'n8n-nodes-base.webhook');
if (webhooks.length) console.log('\nWebhook paths after publishing (production URLs start with /webhook/, not /webhook-test/):');
for (const h of webhooks) {
  const p = h.parameters;
  console.log(`  ${h.name.padEnd(30)} POST /webhook/${p.path}`);
  if (p.httpMethod !== 'POST') fail(`${h.name}: httpMethod must be POST`);
  if (p.authentication !== 'headerAuth') fail(`${h.name}: must be protected with Header Auth`);
  if (p.responseMode !== 'responseNode') fail(`${h.name}: responseMode must be responseNode`);
  if (!UUID.test(h.webhookId || '')) fail(`${h.name}: missing webhookId`);
  const tool = toolByEndpoint[String(p.path || '').split('/').pop()];
  if (!tool) { fail(`${h.name}: path "${p.path}" does not end in a tool endpoint`); continue; }

  let item = { headers: {}, params: {}, query: {}, body: { conversation_id: `conv_check_${Date.now()}`, ...SAMPLES[tool.name] } };
  let current = h.name;
  let http = null;
  const seen = new Set();
  try {
    while (current && !seen.has(current)) {
      seen.add(current);
      const next = wf.connections[current]?.main?.[0]?.[0]?.node;
      const node = next && byName.get(next);
      if (!node) break;
      if (node.type === 'n8n-nodes-base.set') {
        const assigned = {};
        for (const a of node.parameters.assignments?.assignments || []) assigned[a.name] = evaluate(a.value, { json: item });
        if (node.name === 'Config' && base) assigned.base_url = base;
        item = node.parameters.includeOtherFields ? { ...item, ...assigned } : assigned;
      } else if (node.type === 'n8n-nodes-base.httpRequest') {
        http = node;
        break;
      }
      current = next;
    }
    if (!http) { fail(`${h.name}: no HTTP Request node downstream`); continue; }
    const outs = wf.connections[http.name]?.main || [];
    const responds = (output) => (output || []).some((c) => byName.get(c.node)?.type === 'n8n-nodes-base.respondToWebhook');
    if (!responds(outs[0])) fail(`${http.name}: success output must end in Respond to Webhook`);
    if (http.onError === 'continueErrorOutput' && !responds(outs[1])) fail(`${http.name}: error output must end in Respond to Webhook`);
    if (!http.parameters.options?.response?.response?.neverError) warn(`${http.name}: neverError is off, so API error bodies won't reach the voice agent`);
    const url = evaluate(http.parameters.url, { json: item });
    const rawBody = evaluate(http.parameters.jsonBody, { json: item });
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    requests.push({ tool: tool.name, method: http.parameters.method || 'GET', url, body, keyEnv: 'SERVICE_KEY_VOICE' });
  } catch (err) {
    fail(`${h.name}: ${err.message}`);
  }
}

if (requests.length) {
  console.log('\nRequests n8n will send to the API (model choices replaced by samples):');
  for (const r of requests) console.log(`  ${r.tool}: ${r.method} ${r.url}\n    ${JSON.stringify(r.body)}`);
}

async function send(r) {
  const res = await fetch(r.url, {
    method: r.method,
    headers: { 'Content-Type': 'application/json', 'X-Service-Key': process.env[r.keyEnv] || '' },
    body: JSON.stringify(r.body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

if (base && errors.length === 0) {
  const missingKeys = [...new Set(requests.map((r) => r.keyEnv))].filter((k) => !process.env[k]);
  if (missingKeys.length) fail(`${missingKeys.join(', ')} not set, so the API calls cannot be tested`);
  else {
    console.log(`\nCalling ${base} …`);
    for (const r of requests) {
      if (r.tool === 'create_reservation' && !book) {
        console.log('  create_reservation: skipped (add --book to create one test reservation)');
        continue;
      }
      const t0 = Date.now();
      const res = await send(r);
      const ms = Date.now() - t0;
      const line = res.json?.summary || res.json?.message || (res.json?.matched ? `${res.json.matched.length} matched item(s)` : res.text.slice(0, 120));
      const expected = res.status === 200 && (res.json?.ok === true
        || (r.tool === 'cancel_reservation' && res.json?.error_code === 'NOT_FOUND')); // sample ID never exists
      console.log(`  ${expected ? '✓' : '✗'} ${r.tool}: HTTP ${res.status}, ok=${res.json?.ok}, ${ms} ms · ${line}`);
      if (res.json?.reservation?.source) console.log(`    recorded source: ${res.json.reservation.source}`);
      if (!expected) fail(`${r.tool}: expected HTTP 200 with ok:true`);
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
