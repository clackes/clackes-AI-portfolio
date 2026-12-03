// Gemini key: the one set from Nexus (server/data/secrets.json, never sent back in full)
// wins over GEMINI_API_KEY in .env. Changing it takes effect at once, no restart.
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { DATA } from './store.js';

const SECRETS = path.join(DATA, 'secrets.json');
export const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function readSecrets() {
  try {
    return JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
  } catch {
    return {};
  }
}

let cache = { key: null, client: null };

function current() {
  const saved = readSecrets().gemini_key;
  if (saved) return { key: saved, source: 'nexus' };
  if (process.env.GEMINI_API_KEY) return { key: process.env.GEMINI_API_KEY, source: 'env' };
  return { key: null, source: null };
}

/** The Gemini client for the key in use, or null when there is none. */
export function genAI() {
  const { key } = current();
  if (!key) return null;
  if (cache.key !== key) cache = { key, client: new GoogleGenerativeAI(key) };
  return cache.client;
}

/** What Nexus may see: whether a key is set, where it comes from and its last 4 characters. */
export function keyInfo() {
  const { key, source } = current();
  return { set: Boolean(key), source, hint: key ? key.slice(-4) : null, envKey: Boolean(process.env.GEMINI_API_KEY) };
}

/** Asks Google whether the key works (lists the models: costs nothing). null = valid. */
async function problemWith(key) {
  let res;
  try {
    res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return 'Google non risponde: riprova tra poco';
  }
  if (res.ok) return null;
  const body = await res.json().catch(() => ({}));
  const why = body?.error?.message ? `: ${String(body.error.message).slice(0, 160)}` : '';
  return `Google ha rifiutato la chiave (${res.status})${why}`;
}

const checked = new Map(); // key → { at, problem }

/** keyInfo() plus whether Google accepts the key in use (cached 10 minutes). */
export async function keyStatus() {
  const info = keyInfo();
  const { key } = current();
  if (!key) return { ...info, valid: false, problem: null };
  let c = checked.get(key);
  if (!c || Date.now() - c.at > 10 * 60_000) {
    c = { at: Date.now(), problem: await problemWith(key) };
    checked.clear();
    checked.set(key, c);
  }
  return { ...info, valid: !c.problem, problem: c.problem };
}

/** Checks the key with Google before saving it. */
export async function setKey(raw) {
  const key = String(raw || '').trim();
  if (!/^[\w.-]{20,200}$/.test(key)) throw new Error('Questa non sembra una chiave API di Gemini');
  const problem = await problemWith(key);
  if (problem) throw new Error(problem);
  checked.clear();
  checked.set(key, { at: Date.now(), problem: null });
  writeSecrets({ ...readSecrets(), gemini_key: key });
  return keyStatus();
}

/** Forgets the key set from Nexus: the one in .env (if any) is used again. */
export function clearKey() {
  const s = readSecrets();
  delete s.gemini_key;
  writeSecrets(s);
  return keyStatus();
}

function writeSecrets(obj) {
  const tmp = `${SECRETS}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(tmp, SECRETS);
}
