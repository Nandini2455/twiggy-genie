import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export const CONFIG = {
  port: Number(process.env.PORT ?? 3000),
  databasePath: path.resolve(process.env.DATABASE_PATH ?? './data/twiggy.sqlite'),
  datasetDir: path.resolve('./data/twiggy_genie_v1'),
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS ?? 168),
  confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS ?? 300),
  highValueThreshold: 2000,
  orderSimIntervalMs: Number(process.env.ORDER_SIM_INTERVAL_MS ?? 8000),
  deliveryFeeFlat: 35,
  freeDeliveryAbove: 499,
  gstRate: 0.05,
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
  groqApiKey: process.env.GROQ_API_KEY?.trim() || '',
  groqModel: process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile',
  openRouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || '',
  openRouterModel: process.env.OPENROUTER_MODEL?.trim() || 'google/gemini-2.5-flash',
  openAiApiKey: process.env.OPENAI_API_KEY?.trim() || '',
  openAiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
};

export function getActiveLlmProvider(): {
  provider: 'gemini' | 'groq' | 'openrouter' | 'openai' | 'local-planner';
  model: string;
} {
  if (CONFIG.geminiApiKey) return { provider: 'gemini', model: CONFIG.geminiModel };
  if (CONFIG.groqApiKey) return { provider: 'groq', model: CONFIG.groqModel };
  if (CONFIG.openRouterApiKey) return { provider: 'openrouter', model: CONFIG.openRouterModel };
  if (CONFIG.openAiApiKey) return { provider: 'openai', model: CONFIG.openAiModel };
  return { provider: 'local-planner', model: 'twiggy-deterministic-mcp-v1' };
}
