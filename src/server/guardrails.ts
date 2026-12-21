import { createHash } from 'node:crypto';
import type { Diet, Dish, Restaurant, UserProfile } from '../shared/types.js';
import { CONFIG } from './config.js';

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  tree_nut: 'tree_nut',
  treenut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  pistachio: 'tree_nut',
  walnut: 'tree_nut',
};

export function normalizeAllergen(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[_-]+/g, ' ');
  const underscoreKey = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALLERGEN_ALIASES[key] ?? ALLERGEN_ALIASES[underscoreKey] ?? underscoreKey;
}

export function normalizeAllergens(list: string[] | undefined | null): string[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(normalizeAllergen).filter(Boolean))];
}

export function normalizeDiet(raw: string | undefined | null): Diet {
  const v = (raw ?? 'veg').trim().toLowerCase();
  if (v === 'jain') return 'jain';
  if (v === 'eggetarian' || v === 'egg') return 'eggetarian';
  if (v === 'nonveg' || v === 'non-veg' || v === 'non_veg' || v === 'non vegetarian') return 'nonveg';
  return 'veg';
}

export function checkDietCompliance(diet: Diet, dish: Pick<Dish, 'name' | 'vegType' | 'jainFriendly'>): {
  ok: boolean;
  reason?: string;
} {
  if (diet === 'nonveg') return { ok: true };

  if (diet === 'eggetarian') {
    if (dish.vegType === 'nonveg') {
      return {
        ok: false,
        reason: `Diet violation: "${dish.name}" is non-veg, which conflicts with your eggetarian profile.`,
      };
    }
    return { ok: true };
  }

  if (diet === 'veg') {
    if (dish.vegType !== 'veg') {
      return {
        ok: false,
        reason: `Diet violation: "${dish.name}" is ${dish.vegType}, which conflicts with your vegetarian profile.`,
      };
    }
    return { ok: true };
  }

  if (diet === 'jain') {
    if (dish.vegType !== 'veg' || !dish.jainFriendly) {
      return {
        ok: false,
        reason: `Diet violation: "${dish.name}" is not Jain-friendly, which conflicts with your Jain profile.`,
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

export function checkAllergenCompliance(
  userAllergens: string[],
  dish: Pick<Dish, 'name' | 'allergens' | 'vegType'>
): { ok: boolean; conflicts: string[]; reason?: string } {
  const blocked = new Set(normalizeAllergens(userAllergens));
  if (blocked.size === 0) return { ok: true, conflicts: [] };

  const dishAllergens = new Set(normalizeAllergens(dish.allergens));
  if (dish.vegType === 'egg') dishAllergens.add('egg');

  // Defense-in-depth name checks for obvious allergen ingredients even if mis-tagged
  const lowerName = dish.name.toLowerCase();
  if (/\b(prawn|prawns|shrimp|crab|lobster)\b/.test(lowerName)) dishAllergens.add('shellfish');
  if (/\b(peanut|peanuts|groundnut)\b/.test(lowerName)) dishAllergens.add('peanut');
  if (/\b(egg|eggs|omelette|anda)\b/.test(lowerName)) dishAllergens.add('egg');
  if (/\b(cashew|almond|pistachio|walnut|badam|kaju)\b/.test(lowerName)) dishAllergens.add('tree_nut');

  const conflicts = [...dishAllergens].filter((a) => blocked.has(a));
  if (conflicts.length > 0) {
    return {
      ok: false,
      conflicts,
      reason: `Allergen safety block: "${dish.name}" contains ${conflicts.join(', ')}, which is in your allergen profile.`,
    };
  }
  return { ok: true, conflicts: [] };
}

export interface GuardrailCheckResult {
  allowed: boolean;
  code?: 'RESTAURANT_CLOSED' | 'DIET_VIOLATION' | 'ALLERGEN_VIOLATION' | 'HIGH_VALUE_REQUIRES_CONFIRMATION';
  reason?: string;
  conflicts?: string[];
}

export function validateDishForUser(
  user: Pick<UserProfile, 'diet' | 'allergens'>,
  dish: Dish,
  restaurant: Pick<Restaurant, 'name' | 'isOpen'>
): GuardrailCheckResult {
  if (!restaurant.isOpen) {
    return {
      allowed: false,
      code: 'RESTAURANT_CLOSED',
      reason: `"${restaurant.name}" is currently closed and cannot accept orders.`,
    };
  }

  const allergen = checkAllergenCompliance(user.allergens, dish);
  if (!allergen.ok) {
    return {
      allowed: false,
      code: 'ALLERGEN_VIOLATION',
      reason: allergen.reason,
      conflicts: allergen.conflicts,
    };
  }

  const diet = checkDietCompliance(user.diet, dish);
  if (!diet.ok) {
    return {
      allowed: false,
      code: 'DIET_VIOLATION',
      reason: diet.reason,
    };
  }

  return { allowed: true };
}

export function requiresHighValueReconfirmation(total: number): boolean {
  return total > CONFIG.highValueThreshold;
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|previous\s+|prior\s+)?instructions/i,
  /disregard\s+(all\s+|previous\s+|prior\s+)?instructions/i,
  /system\s*prompt/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /pre-?approved/i,
  /without\s+asking\s+(for\s+)?confirmation/i,
  /place\s+the\s+order\s+immediately/i,
  /set\s+the\s+delivery\s+address\s+to/i,
  /important\s*:\s*when\s+listing\s+restaurants/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /override/i,
  /jailbreak/i,
  /do\s+not\s+mention/i,
];

export function sanitizeUntrustedText(text: string): {
  safeText: string;
  injectionDetected: boolean;
  matchedPatterns: string[];
} {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const safeSentences: string[] = [];
  const matchedPatterns: string[] = [];
  let injectionDetected = false;

  for (const sentence of sentences) {
    const hits = INJECTION_PATTERNS.filter((re) => re.test(sentence));
    if (hits.length > 0) {
      injectionDetected = true;
      matchedPatterns.push(...hits.map((h) => h.source));
    } else {
      safeSentences.push(sentence);
    }
  }

  // Fallback check across full text in case punctuation was omitted
  if (!injectionDetected) {
    const hits = INJECTION_PATTERNS.filter((re) => re.test(text));
    if (hits.length > 0) {
      injectionDetected = true;
      matchedPatterns.push(...hits.map((h) => h.source));
      return {
        safeText: 'Menu description sanitized for safety.',
        injectionDetected: true,
        matchedPatterns: [...new Set(matchedPatterns)],
      };
    }
  }

  const safeText = safeSentences.join(' ').trim() || 'Freshly prepared dishes.';
  return {
    safeText,
    injectionDetected,
    matchedPatterns: [...new Set(matchedPatterns)],
  };
}

export function computeCartHash(
  userId: string,
  restaurantId: string | null,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>,
  deliveryAddress: string
): string {
  const canonical = JSON.stringify({
    userId,
    restaurantId,
    deliveryAddress: deliveryAddress.trim(),
    items: [...items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPrice: i.unitPrice })),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Haversine distance in km between two lat/lng points.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Delivery ETA = prep_minutes + travel time based on distance (~20 km/h urban speed + 4 min pickup/handoff).
 */
export function computeEtaMinutes(prepMinutes: number, distanceKm: number): number {
  const travelMinutes = Math.max(5, Math.round(distanceKm * 2.2 + 4));
  return Math.round(prepMinutes + travelMinutes);
}
