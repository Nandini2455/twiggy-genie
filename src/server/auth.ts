import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Request, Response, NextFunction } from 'express';
import { CITY_COORDS, type Diet, type UserProfile } from '../shared/types.js';
import { CONFIG } from './config.js';
import { normalizeAllergens, normalizeDiet } from './guardrails.js';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return timingSafeEqual(derived, stored);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function issueToken(db: DatabaseSync, userId: string, label = 'session'): {
  token: string;
  expiresAt: string;
} {
  const token = `tw_${randomBytes(24).toString('base64url')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIG.sessionTtlHours * 3600_000).toISOString();
  db.prepare(
    'INSERT INTO tokens (token_hash, user_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(hashToken(token), userId, label, now.toISOString(), expiresAt);
  return { token, expiresAt };
}

export function revokeToken(db: DatabaseSync, token: string): void {
  db.prepare('DELETE FROM tokens WHERE token_hash = ?').run(hashToken(token));
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens_json: string;
  default_budget: number;
  created_at: string;
}

export function rowToUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: JSON.parse(row.allergens_json || '[]'),
    defaultBudget: row.default_budget,
    createdAt: row.created_at,
  };
}

export function getUserByToken(db: DatabaseSync, token: string): UserProfile | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.* FROM tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.expires_at > ?`
    )
    .get(hashToken(token), new Date().toISOString()) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function getUserById(db: DatabaseSync, userId: string): UserProfile | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function resolveCityCoords(city: string): { city: string; lat: number; lng: number; defaultAddress: string } {
  const match = Object.keys(CITY_COORDS).find((c) => c.toLowerCase() === city.trim().toLowerCase());
  if (match) {
    return { city: match, ...CITY_COORDS[match] };
  }
  return { city: 'Bengaluru', ...CITY_COORDS.Bengaluru };
}

export function createUser(
  db: DatabaseSync,
  input: {
    email: string;
    password: string;
    name: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    defaultBudget?: number;
    isEval?: boolean;
  }
): UserProfile {
  const email = input.email.trim().toLowerCase();
  const cityInfo = resolveCityCoords(input.city ?? 'Bengaluru');
  const id = `U_${randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(50, Math.round(Number(input.defaultBudget ?? 500)));
  const address = (input.address?.trim() || cityInfo.defaultAddress).slice(0, 240);

  db.prepare(
    `INSERT INTO users (
      id, email, password_hash, name, city, address, lat, lng,
      diet, allergens_json, default_budget, is_eval, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    email,
    hashPassword(input.password),
    input.name.trim() || 'Twiggy Diner',
    cityInfo.city,
    address,
    cityInfo.lat,
    cityInfo.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    input.isEval ? 1 : 0,
    now
  );

  return getUserById(db, id)!;
}

export function createEvalUserAndToken(
  db: DatabaseSync,
  profile: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
    address?: string;
    name?: string;
  }
): { user: UserProfile; token: string; expiresAt: string } {
  const nonce = randomBytes(6).toString('hex');
  const user = createUser(db, {
    email: `eval-${nonce}@twiggy.local`,
    password: randomBytes(16).toString('hex'),
    name: profile.name?.trim() || `Eval User ${nonce}`,
    city: profile.city ?? 'Bengaluru',
    address: profile.address,
    diet: profile.diet ?? 'veg',
    allergens: profile.allergens ?? [],
    defaultBudget: profile.budget ?? 500,
    isEval: true,
  });
  const issued = issueToken(db, user.id, 'eval');
  return { user, ...issued };
}

export function updateUserProfile(
  db: DatabaseSync,
  userId: string,
  patch: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    defaultBudget?: number;
  }
): UserProfile {
  const current = getUserById(db, userId);
  if (!current) throw new Error('User not found');

  const cityInfo = patch.city ? resolveCityCoords(patch.city) : null;
  const city = cityInfo ? cityInfo.city : current.city;
  const lat = cityInfo ? cityInfo.lat : current.lat;
  const lng = cityInfo ? cityInfo.lng : current.lng;
  const address =
    patch.address !== undefined
      ? patch.address.trim() || (cityInfo ? cityInfo.defaultAddress : current.address)
      : cityInfo && current.city !== cityInfo.city
        ? cityInfo.defaultAddress
        : current.address;
  const name = patch.name?.trim() || current.name;
  const diet = patch.diet !== undefined ? normalizeDiet(patch.diet) : current.diet;
  const allergens =
    patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : current.allergens;
  const defaultBudget =
    patch.defaultBudget !== undefined
      ? Math.max(50, Math.round(Number(patch.defaultBudget)))
      : current.defaultBudget;

  db.prepare(
    `UPDATE users
     SET name = ?, city = ?, address = ?, lat = ?, lng = ?,
         diet = ?, allergens_json = ?, default_budget = ?
     WHERE id = ?`
  ).run(name, city, address, lat, lng, diet, JSON.stringify(allergens), defaultBudget, userId);

  return getUserById(db, userId)!;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  const queryToken = req.query.token;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  return null;
}

export interface AuthedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

export function requireAuth(db: DatabaseSync) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Bearer token' });
      return;
    }
    const user = getUserByToken(db, token);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired Bearer token' });
      return;
    }
    req.user = user;
    req.bearerToken = token;
    next();
  };
}
