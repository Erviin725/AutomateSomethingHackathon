// Service keys (n8n / ElevenLabs) and the stateless admin session cookie.

import crypto from 'node:crypto';
import { unauthorized } from './errors.js';

export const ADMIN_COOKIE = 'hp_admin';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

/** Constant-time comparison; false when either side is empty. */
export function safeEqual(a, b) {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/** The reservation source is decided by WHICH key was used (decision D2). */
export function sourceForServiceKey(key) {
  if (safeEqual(key, process.env.SERVICE_KEY_CHAT)) return 'AI_CHAT';
  if (safeEqual(key, process.env.SERVICE_KEY_VOICE)) return 'AI_VOICE';
  return null;
}

export function requireServiceKey(req, res, next) {
  const source = sourceForServiceKey(req.get('X-Service-Key'));
  if (!source) return next(unauthorized('Missing or invalid X-Service-Key header.'));
  req.serviceSource = source;
  return next();
}

function signingKey() {
  // Changing ADMIN_PASSWORD invalidates existing sessions.
  return `${process.env.SESSION_SECRET || ''}|${process.env.ADMIN_PASSWORD || ''}`;
}

function sign(payload) {
  return crypto.createHmac('sha256', signingKey()).update(payload).digest('base64url');
}

export function adminConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET);
}

export function checkAdminPassword(password) {
  return adminConfigured() && safeEqual(password, process.env.ADMIN_PASSWORD);
}

export function setAdminCookie(req, res) {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  res.cookie(ADMIN_COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    secure: req.secure,
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearAdminCookie(req, res) {
  res.clearCookie(ADMIN_COOKIE, { httpOnly: true, secure: req.secure, sameSite: 'lax', path: '/' });
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1 && part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function isAdmin(req) {
  if (!adminConfigured()) return false;
  const value = readCookie(req, ADMIN_COOKIE);
  if (!value) return false;
  const [payload, signature] = value.split('.');
  if (!payload || !signature || !safeEqual(signature, sign(payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof exp === 'number' && exp > Date.now();
  } catch {
    return false;
  }
}

export function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return next(unauthorized('Admin login required.'));
  return next();
}

/** /api/admin/export: admin session OR the read-only EXPORT_KEY. */
export function requireAdminOrExportKey(req, res, next) {
  if (isAdmin(req) || safeEqual(req.get('X-Service-Key'), process.env.EXPORT_KEY)) return next();
  return next(unauthorized('Admin login or a valid export key is required.'));
}

/** Which secrets are set (booleans only, never values). Shown in /api/health. */
export function configStatus() {
  const keys = [process.env.SERVICE_KEY_CHAT, process.env.SERVICE_KEY_VOICE, process.env.EXPORT_KEY].filter(Boolean);
  return {
    admin_password: Boolean(process.env.ADMIN_PASSWORD),
    session_secret: Boolean(process.env.SESSION_SECRET),
    service_key_chat: Boolean(process.env.SERVICE_KEY_CHAT),
    service_key_voice: Boolean(process.env.SERVICE_KEY_VOICE),
    export_key: Boolean(process.env.EXPORT_KEY),
    service_keys_distinct: new Set(keys).size === keys.length,
    public_chat_url: Boolean(process.env.PUBLIC_CHAT_URL),
    elevenlabs_agent_id: Boolean(process.env.ELEVENLABS_AGENT_ID),
  };
}
