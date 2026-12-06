// Generates the integration configs from one set of tool definitions:
//   n8n/WF-A-voice-tools.json        n8n workflow: ElevenLabs → n8n webhooks → Replit tool API
//   n8n/WF-B-chat.json               n8n workflow: Hosted Chat → AI Agent with HTTP tools → Replit tool API
//   elevenlabs/tools/<tool>.json     ElevenLabs webhook tool configs (body of POST /v1/convai/tools)
//
//   npm run build:integrations
//
// Edit this script or the prompts in prompts/, never the generated files by hand. Then rebuild and commit.
// n8n node types and typeVersions were checked against the n8n 3.4.4 source (current stable on 2026-12-05).
// ElevenLabs fields follow the current ElevenAgents tool API reference (checked 2026-12-05).
// IDs are derived from fixed names, so rebuilding gives the same files.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function stableId(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('/')).digest('hex');
  // Format as a version-4-style UUID so n8n accepts it as a node or webhook ID.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function readPrompt(file) {
  return fs.readFileSync(path.join(root, 'prompts', file), 'utf8').replace(/\r\n/g, '\n').trim();
}

// ---------------------------------------------------------------------------------------------
// Tool definitions shared by the chat agent (WF-B) and the voice agent (ElevenLabs).
// They mirror API_CONTRACT.md §6. conversation_id is never filled by the model: n8n uses the chat
// sessionId, ElevenLabs the system__conversation_id dynamic variable.
// ---------------------------------------------------------------------------------------------

const ROOM_TYPE_NAMES = ['Double Standard Balcony', 'Double Standard', 'Double Business Economy', 'Single Business Economy'];

export const TOOLS = [
  {
    name: 'check_availability',
    endpoint: 'check-availability',
    description: 'Live availability and prices for a stay. Call it whenever the guest asks about availability or prices, whenever the dates, guests or room type change, and again right before create_reservation. Returns all four room types (rooms_left, available, price_per_night, total_price), the normalized dates with weekdays (check_in_display, check_out_display), nights, alternatives and a summary. On a problem it returns ok:false with a message.',
    params: [
      { key: 'check_in', type: 'string', required: true, description: 'Arrival date as YYYY-MM-DD. If the guest gave no year, MM-DD is accepted and the server picks the next future date.' },
      { key: 'check_out', type: 'string', required: true, description: 'Departure date as YYYY-MM-DD (the day the guest leaves, not the last night). MM-DD is accepted.' },
      { key: 'number_of_guests', type: 'integer', required: true, description: 'Number of guests in ONE room: 1 or 2.' },
      { key: 'room_type', type: 'string', required: false, enum: ROOM_TYPE_NAMES, chatDefault: '', description: `The room type the guest asked for, if any: ${ROOM_TYPE_NAMES.join(', ')}. Leave it empty to see every type.` },
    ],
  },
  {
    name: 'get_hotel_information',
    endpoint: 'hotel-info',
    description: 'Hotel facts and policies: address, check-in and check-out times, reception hours and contact, breakfast, Wi-Fi, parking, payment, cancellation, children, pets, smoking. Returns matched items for the topic plus all items. Answer only from what it returns.',
    params: [
      { key: 'topic', type: 'string', required: false, chatDefault: '', description: 'Short topic the guest asked about, e.g. breakfast, parking, pets, check-in, cancellation, contact. Empty for everything.' },
    ],
  },
  {
    name: 'create_reservation',
    endpoint: 'create-reservation',
    description: 'Books ONE room. Call only after the guest has explicitly confirmed your booking summary and a fresh check_availability shows the room type available. Success only when ok is true and reservation.reservation_id is present. ok:false means NOT booked (NO_AVAILABILITY includes alternatives). Repeating the exact same request never creates a second booking.',
    params: [
      { key: 'room_type', type: 'string', required: true, enum: ROOM_TYPE_NAMES, description: `Room type: ${ROOM_TYPE_NAMES.join(', ')}.` },
      { key: 'check_in', type: 'string', required: true, description: 'Arrival date as YYYY-MM-DD, the same as in the confirmed summary.' },
      { key: 'check_out', type: 'string', required: true, description: 'Departure date as YYYY-MM-DD, the same as in the confirmed summary.' },
      { key: 'number_of_guests', type: 'integer', required: true, description: 'Number of guests in this room.' },
      { key: 'guest_name', type: 'string', required: true, description: 'Full name as confirmed by the guest.' },
      { key: 'guest_email', type: 'string', required: true, description: 'Email exactly as the guest confirmed it.' },
      { key: 'guest_phone', type: 'string', required: true, description: 'Phone number, with country code if the guest gave one.' },
      { key: 'room_sequence', type: 'integer', required: false, chatDefault: 1, description: '1 normally. 2, 3, ... only when the same guest books another room of the same type for the same dates in this conversation.' },
    ],
  },
  {
    name: 'cancel_reservation',
    endpoint: 'cancel-reservation',
    description: 'Cancels an existing reservation for the guest. Needs the reservation ID AND the email address the booking was made with. Call it first WITHOUT confirm: it returns the booking (dates, room, name), whether it is a late cancellation and any charge, and cancels nothing. Read that back, ask the guest to confirm, and only after a clear yes call it again with confirm=true. Cancelled only when ok is true and cancelled is true. ok:false NOT_FOUND means the ID and email do not match a booking: nothing was cancelled, ask the guest to check both. CANNOT_CANCEL means the stay has started: give the reception contact.',
    params: [
      { key: 'reservation_id', type: 'string', required: true, description: 'Reservation ID as the guest gives it, e.g. HP-1002 (the digits are enough).' },
      { key: 'guest_email', type: 'string', required: true, description: 'Email address the booking was made with, exactly as the guest spells it.' },
      { key: 'confirm', type: 'boolean', required: false, chatDefault: false, description: 'false (or leave out) to look the booking up first. true ONLY after the guest clearly confirmed this cancellation.' },
    ],
  },
];

// ---------------------------------------------------------------------------------------------
// WF-B — Customer AI Chat (n8n Hosted Chat)
// ---------------------------------------------------------------------------------------------

const TRIGGER = 'When chat message received';
const SESSION_ID = `$('${TRIGGER}').first().json.sessionId`;
const CHAT_BASE_URL = "$('Config').first().json.base_url.replace(/\\/+$/, '')";
const CHAT_KEY_CREDENTIAL = 'Hotel Premium – chat service key';

function fromAI({ key, type, description, chatDefault }) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const args = [`'${key}'`, `'${esc(description)}'`, `'${type === 'integer' ? 'number' : type}'`];
  if (chatDefault !== undefined) args.push(typeof chatDefault === 'string' ? `'${esc(chatDefault)}'` : String(chatDefault));
  return `={{ $fromAI(${args.join(', ')}) }}`;
}

function chatToolNode(wf, tool, position) {
  return {
    id: stableId(wf, tool.name),
    name: tool.name,
    type: 'n8n-nodes-base.httpRequestTool',
    typeVersion: 4.5,
    position,
    notes: `Credential: Header Auth → "${CHAT_KEY_CREDENTIAL}"`,
    notesInFlow: true,
    parameters: {
      descriptionType: 'manual',
      toolDescription: tool.description,
      method: 'POST',
      url: `={{ ${CHAT_BASE_URL} }}/api/tools/${tool.endpoint}`,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'keypair',
      bodyParameters: {
        parameters: [
          // Filled by n8n from the chat session, never by the model (idempotency, API_CONTRACT §3.4).
          { name: 'conversation_id', value: `={{ ${SESSION_ID} }}` },
          ...tool.params.map((p) => ({ name: p.key, value: fromAI(p) })),
        ],
      },
      options: { timeout: 20000 },
    },
  };
}

function configNode(wf, position) {
  return {
    id: stableId(wf, 'Config'),
    name: 'Config',
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    position,
    notes: 'Set base_url to the published Replit app URL',
    notesInFlow: true,
    parameters: {
      assignments: {
        assignments: [
          { id: stableId(wf, 'Config', 'base_url'), name: 'base_url', value: 'https://YOUR-APP-NAME.replit.app', type: 'string' },
        ],
      },
      includeOtherFields: true,
      options: {},
    },
  };
}

function sticky(wf, position, width, height, lines) {
  return {
    id: stableId(wf, 'sticky-setup'),
    name: 'Setup notes',
    type: 'n8n-nodes-base.stickyNote',
    typeVersion: 1,
    position,
    parameters: { width, height, color: 4, content: lines.join('\n') },
  };
}

const GENERATED = '_Generated by scripts/build-integrations.js for n8n 3.4 (current stable on 2026-12-05)._';

function buildWfB() {
  const wf = 'hotel-premium/WF-B';
  const nodes = [
    sticky(wf, [-460, -260], 420, 400, [
      '## Hotel Premium · WF-B customer chat',
      '',
      '**After import (see n8n/README.md):**',
      '1. **Config**: set `base_url` to the published Replit URL (`https://<app>.replit.app`).',
      `2. Each of the 3 tool nodes: credential **Header Auth → "${CHAT_KEY_CREDENTIAL}"** (Name \`X-Service-Key\`, Value = SERVICE_KEY_CHAT).`,
      '3. **Anthropic Chat Model**: pick your Anthropic credential or Gateway credits, and the model.',
      '4. Test with **Open chat**, then **Publish/Activate**.',
      '5. Copy the production Hosted Chat URL into the Replit secret `PUBLIC_CHAT_URL`.',
      '',
      'No booking logic lives here: the tools call the Replit API, which validates, prices and books.',
      '',
      GENERATED,
    ]),
    {
      id: stableId(wf, TRIGGER),
      name: TRIGGER,
      type: '@n8n/n8n-nodes-langchain.chatTrigger',
      typeVersion: 1.5,
      position: [0, 0],
      webhookId: stableId(wf, 'chat-webhook'),
      parameters: {
        public: true,
        mode: 'hostedChat',
        authentication: 'none',
        initialMessages: [
          'Welcome to Hotel Premium in Skopje! 👋',
          'I can check room availability, answer questions about the hotel and book a room for you. How can I help?',
        ].join('\n'),
        options: {
          title: 'Hotel Premium',
          subtitle: 'AI receptionist · demonstration hotel, fictional data',
          inputPlaceholder: 'Type your message…',
          responseMode: 'lastNode',
        },
      },
    },
    configNode(wf, [220, 0]),
    {
      id: stableId(wf, 'AI Agent'),
      name: 'AI Agent',
      type: '@n8n/n8n-nodes-langchain.agent',
      typeVersion: 3.1,
      position: [460, 0],
      onError: 'continueErrorOutput',
      parameters: {
        promptType: 'define',
        text: `={{ $('${TRIGGER}').first().json.chatInput }}`,
        options: {
          systemMessage: `=${readPrompt('chat-agent-system-prompt.md')}`,
          maxIterations: 10,
          enableStreaming: false,
        },
      },
    },
    {
      id: stableId(wf, 'Error reply'),
      name: 'Error reply',
      type: 'n8n-nodes-base.set',
      typeVersion: 3.4,
      position: [800, 120],
      notes: 'Shown in the chat if the AI model or the agent fails',
      notesInFlow: true,
      parameters: {
        assignments: {
          assignments: [
            {
              id: stableId(wf, 'Error reply', 'output'),
              name: 'output',
              value: "I'm sorry, I'm having a technical problem right now, and nothing has been booked. Please send your message again in a moment, or book on our website.",
              type: 'string',
            },
          ],
        },
        options: {},
      },
    },
    {
      id: stableId(wf, 'Anthropic Chat Model'),
      name: 'Anthropic Chat Model',
      type: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
      typeVersion: 1.6,
      position: [260, 260],
      notes: 'Credential: your Anthropic key or Gateway credits',
      notesInFlow: true,
      parameters: {
        model: { __rl: true, mode: 'list', value: 'claude-opus-5-5', cachedResultName: 'Claude Opus 5.5' },
        options: { maxTokensToSample: 8000, thinkingMode: 'adaptive', effort: 'medium' },
      },
    },
    {
      id: stableId(wf, 'Simple Memory'),
      name: 'Simple Memory',
      type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
      typeVersion: 1.4,
      position: [420, 260],
      parameters: { sessionIdType: 'customKey', sessionKey: `={{ ${SESSION_ID} }}`, contextWindowLength: 20 },
    },
    ...TOOLS.map((tool, i) => chatToolNode(wf, tool, [580 + i * 160, 260])),
  ];

  const to = (node, type = 'main') => [[{ node, type, index: 0 }]];
  const connections = {
    [TRIGGER]: { main: to('Config') },
    Config: { main: to('AI Agent') },
    // Output 0 = success (the agent's answer goes back to the chat), output 1 = error branch.
    'AI Agent': { main: [[], [{ node: 'Error reply', type: 'main', index: 0 }]] },
    'Anthropic Chat Model': { ai_languageModel: to('AI Agent', 'ai_languageModel') },
    'Simple Memory': { ai_memory: to('AI Agent', 'ai_memory') },
    ...Object.fromEntries(TOOLS.map((t) => [t.name, { ai_tool: to('AI Agent', 'ai_tool') }])),
  };

  return { name: 'Hotel Premium · WF-B Customer AI Chat', nodes, connections, pinData: {}, settings: { executionOrder: 'v1' }, active: false, tags: [] };
}

// ---------------------------------------------------------------------------------------------
// WF-A — Voice Tools API (ElevenLabs webhook tools → n8n → Replit)
// Three webhooks protected by Header Auth. Each forwards the JSON body unchanged to the matching
// Replit tool endpoint and returns the API's JSON unchanged (always HTTP 200, so the voice agent
// can read ok:false messages). If Replit can't be reached, it returns ok:false UPSTREAM_UNAVAILABLE.
// ---------------------------------------------------------------------------------------------

export const WEBHOOK_PREFIX = 'hotel-premium';
const VOICE_SECRET_CREDENTIAL = 'Hotel Premium – voice webhook secret';
const VOICE_KEY_CREDENTIAL = 'Hotel Premium – voice service key';

function buildWfA() {
  const wf = 'hotel-premium/WF-A';
  const nodes = [
    sticky(wf, [-520, -300], 440, 420, [
      '## Hotel Premium · WF-A voice tools',
      '',
      '**After import (see n8n/README.md):**',
      '1. **Config**: set `base_url` to the published Replit URL.',
      `2. The 3 webhook nodes: credential **Header Auth → "${VOICE_SECRET_CREDENTIAL}"** (Name \`X-Webhook-Secret\`, Value = N8N_VOICE_WEBHOOK_SECRET).`,
      `3. **Forward to Replit**: credential **Header Auth → "${VOICE_KEY_CREDENTIAL}"** (Name \`X-Service-Key\`, Value = SERVICE_KEY_VOICE).`,
      '4. **Publish/Activate**, then give ElevenLabs the **production** URLs (`/webhook/…`, never `/webhook-test/…`).',
      '',
      'n8n only forwards: the Replit API validates, prices and books.',
      '',
      GENERATED,
    ]),
  ];
  const connections = {};
  const link = (from, to, output = 0) => {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: 'main', index: 0 });
  };

  TOOLS.forEach((tool, i) => {
    const y = i * 200;
    const hookName = `POST ${tool.endpoint}`;
    const routeName = `Route → ${tool.endpoint}`;
    nodes.push({
      id: stableId(wf, hookName),
      name: hookName,
      type: 'n8n-nodes-base.webhook',
      typeVersion: 2.2,
      position: [0, y],
      webhookId: stableId(wf, 'webhook', tool.endpoint),
      notes: `Credential: Header Auth → "${VOICE_SECRET_CREDENTIAL}"`,
      notesInFlow: true,
      parameters: {
        httpMethod: 'POST',
        path: `${WEBHOOK_PREFIX}/${tool.endpoint}`,
        authentication: 'headerAuth',
        responseMode: 'responseNode',
        options: {},
      },
    });
    nodes.push({
      id: stableId(wf, routeName),
      name: routeName,
      type: 'n8n-nodes-base.set',
      typeVersion: 3.4,
      position: [240, y],
      parameters: {
        assignments: { assignments: [{ id: stableId(wf, routeName, 'endpoint'), name: 'endpoint', value: tool.endpoint, type: 'string' }] },
        includeOtherFields: true,
        options: {},
      },
    });
    link(hookName, routeName);
    link(routeName, 'Config');
  });

  nodes.push(configNode(wf, [480, 200]));
  nodes.push({
    id: stableId(wf, 'Forward to Replit'),
    name: 'Forward to Replit',
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.5,
    position: [720, 200],
    onError: 'continueErrorOutput',
    notes: `Credential: Header Auth → "${VOICE_KEY_CREDENTIAL}"`,
    notesInFlow: true,
    parameters: {
      method: 'POST',
      url: "={{ $json.base_url.replace(/\\/+$/, '') }}/api/tools/{{ $json.endpoint }}",
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: '={{ JSON.stringify($json.body || {}) }}',
      options: {
        timeout: 15000,
        // Pass the API's own answer through for every status code (401 / 4xx / 5xx bodies are JSON too).
        response: { response: { neverError: true } },
      },
    },
  });
  nodes.push({
    id: stableId(wf, 'Respond with API answer'),
    name: 'Respond with API answer',
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    position: [980, 120],
    parameters: { respondWith: 'firstIncomingItem', options: { responseCode: 200, enableStreaming: false } },
  });
  nodes.push({
    id: stableId(wf, 'Respond: booking system unreachable'),
    name: 'Respond: booking system unreachable',
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    position: [980, 320],
    notes: 'Replit could not be reached (network error or timeout)',
    notesInFlow: true,
    parameters: {
      respondWith: 'json',
      responseBody: JSON.stringify({
        ok: false,
        error_code: 'UPSTREAM_UNAVAILABLE',
        message: "The booking system can't be reached right now, so nothing has been checked or booked. Please try again in a moment.",
      }, null, 2),
      options: { responseCode: 200, enableStreaming: false },
    },
  });
  link('Config', 'Forward to Replit');
  link('Forward to Replit', 'Respond with API answer', 0);
  link('Forward to Replit', 'Respond: booking system unreachable', 1);

  return { name: 'Hotel Premium · WF-A Voice Tools API', nodes, connections, pinData: {}, settings: { executionOrder: 'v1' }, active: false, tags: [] };
}

// ---------------------------------------------------------------------------------------------
// ElevenLabs webhook tools: the JSON body for POST https://api.elevenlabs.io/v1/convai/tools.
// The dashboard fields are the same; elevenlabs/README.md lists them field by field.
// ---------------------------------------------------------------------------------------------

export const N8N_BASE_PLACEHOLDER = 'https://YOUR-N8N-INSTANCE.app.n8n.cloud';

function buildElevenLabsTool(tool) {
  const properties = { conversation_id: { type: 'string', dynamic_variable: 'system__conversation_id' } };
  for (const p of tool.params) {
    properties[p.key] = { type: p.type, description: p.description, ...(p.enum ? { enum: p.enum } : {}) };
  }
  return {
    tool_config: {
      type: 'webhook',
      name: tool.name,
      description: tool.description,
      response_timeout_secs: 20,
      pre_tool_speech: 'force',
      ...(tool.name === 'create_reservation' ? { interruption_mode: 'disable_during_tool' } : {}),
      api_schema: {
        url: `${N8N_BASE_PLACEHOLDER}/webhook/${WEBHOOK_PREFIX}/${tool.endpoint}`,
        method: 'POST',
        content_type: 'application/json',
        request_headers: { 'X-Webhook-Secret': { secret_id: 'REPLACE_WITH_YOUR_SECRET_ID' } },
        request_body_schema: {
          type: 'object',
          description: `Body for the ${tool.name} tool. Sent unchanged to the Hotel Premium API.`,
          required: ['conversation_id', ...tool.params.filter((p) => p.required).map((p) => p.key)],
          properties,
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------

function write(rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`wrote ${rel}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  write('n8n/WF-A-voice-tools.json', buildWfA());
  write('n8n/WF-B-chat.json', buildWfB());
  for (const tool of TOOLS) write(`elevenlabs/tools/${tool.name}.json`, buildElevenLabsTool(tool));
}
