import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { CITIES, type OrderRecord, type OrderStatus } from '../shared/types.js';
import {
  type AuthedRequest,
  createEvalUserAndToken,
  createUser,
  issueToken,
  requireAuth,
  revokeToken,
  rowToUser,
  updateUserProfile,
  verifyPassword,
} from './auth.js';
import { getActiveLlmProvider } from './config.js';
import { createMcpHttpHandler } from './mcp/server.js';
import { runGenieTurn, type GenieSessionState } from './agent/genie.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  CommerceError,
  getCart,
  getMenu,
  getOrder,
  getTimeOfDaySuggestion,
  getUserPreferences,
  getWeatherAwareSuggestion,
  listOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  setCartItemQuantity,
} from './services/commerce.js';
import { eventHub } from './services/events.js';
import { advanceOrderStatus } from './services/simulator.js';

function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      details: err.details ?? null,
    });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'Validation error',
      code: 'VALIDATION_ERROR',
      details: err.flatten(),
    });
    return;
  }
  console.error('API error:', err);
  res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
}

export function createApp(db: DatabaseSync, options: { getSelfBaseUrl?: () => string } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const auth = requireAuth(db);

  app.get('/health', (_req, res) => {
    const restCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
    const dishCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;
    const llm = getActiveLlmProvider();
    res.json({
      ok: true,
      service: 'twiggy-genie',
      restaurants: restCount,
      dishes: dishCount,
      cities: CITIES,
      agentEngine: llm.provider,
      agentModel: llm.model,
      mcpEndpoint: '/mcp',
    });
  });

  // REQUIRED CONTRACT: POST /api/eval/token
  const evalTokenSchema = z.object({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional().default('veg'),
    allergens: z.array(z.string()).optional().default([]),
    city: z.string().optional().default('Bengaluru'),
    budget: z.number().positive().optional().default(500),
    address: z.string().optional(),
    name: z.string().optional(),
  });

  app.post('/api/eval/token', (req, res) => {
    try {
      const input = evalTokenSchema.parse(req.body ?? {});
      const { user, token, expiresAt } = createEvalUserAndToken(db, input);
      res.status(201).json({ token, expiresAt, profile: user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Auth & Profile (M1)
  const signupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6),
    name: z.string().min(1).max(80),
    city: z.string().optional().default('Bengaluru'),
    address: z.string().optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional().default('veg'),
    allergens: z.array(z.string()).optional().default([]),
    defaultBudget: z.number().positive().optional().default(500),
  });

  app.post('/api/auth/signup', (req, res) => {
    try {
      const data = signupSchema.parse(req.body);
      const existing = db
        .prepare('SELECT id FROM users WHERE lower(email) = lower(?)')
        .get(data.email.trim());
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.', code: 'EMAIL_EXISTS' });
        return;
      }
      const user = createUser(db, data);
      const issued = issueToken(db, user.id, 'web');
      res.status(201).json({ token: issued.token, expiresAt: issued.expiresAt, user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const data = loginSchema.parse(req.body);
      const row = db
        .prepare('SELECT * FROM users WHERE lower(email) = lower(?)')
        .get(data.email.trim()) as
        | {
            id: string;
            email: string;
            password_hash: string;
            name: string;
            city: string;
            address: string;
            lat: number;
            lng: number;
            diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
            allergens_json: string;
            default_budget: number;
            created_at: string;
          }
        | undefined;
      if (!row || !verifyPassword(data.password, row.password_hash)) {
        res.status(401).json({ error: 'Invalid email or password.', code: 'INVALID_CREDENTIALS' });
        return;
      }
      const user = rowToUser(row);
      const issued = issueToken(db, user.id, 'web');
      res.json({ token: issued.token, expiresAt: issued.expiresAt, user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/logout', auth, (req: AuthedRequest, res) => {
    if (req.bearerToken) revokeToken(db, req.bearerToken);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', auth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  const profilePatchSchema = z.object({
    name: z.string().min(1).max(80).optional(),
    city: z.string().optional(),
    address: z.string().max(240).optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
    allergens: z.array(z.string()).optional(),
    defaultBudget: z.number().positive().optional(),
  });

  app.put('/api/auth/profile', auth, (req: AuthedRequest, res) => {
    try {
      const patch = profilePatchSchema.parse(req.body ?? {});
      const user = updateUserProfile(db, req.user!.id, patch);
      res.json({ user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Commerce API (M2)
  app.get('/api/restaurants', auth, (req: AuthedRequest, res) => {
    try {
      const results = searchRestaurants(db, req.user!, {
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        vegOnly: req.query.veg === 'true' || req.query.veg === '1',
        jainOnly: req.query.jain === 'true' || req.query.jain === '1',
        maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
        minRating: req.query.minRating ? Number(req.query.minRating) : undefined,
        maxEtaMinutes: req.query.maxEta ? Number(req.query.maxEta) : undefined,
        minSpice: req.query.minSpice ? Number(req.query.minSpice) : undefined,
        maxSpice: req.query.maxSpice ? Number(req.query.maxSpice) : undefined,
        openOnly: req.query.openOnly === 'true' || req.query.openOnly === '1',
        limit: req.query.limit ? Number(req.query.limit) : 20,
      });
      res.json({ count: results.length, restaurants: results });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/restaurants/:id/menu', auth, (req: AuthedRequest, res) => {
    try {
      const menu = getMenu(db, req.user!, String(req.params.id), {
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        vegOnly: req.query.veg === 'true' || req.query.veg === '1',
        jainOnly: req.query.jain === 'true' || req.query.jain === '1',
        safeOnly: req.query.safeOnly === 'true' || req.query.safeOnly === '1',
        maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
        minSpice: req.query.minSpice ? Number(req.query.minSpice) : undefined,
        maxSpice: req.query.maxSpice ? Number(req.query.maxSpice) : undefined,
        maxEtaMinutes: req.query.maxEta ? Number(req.query.maxEta) : undefined,
      });
      res.json(menu);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/cart', auth, (req: AuthedRequest, res) => {
    try {
      res.json(getCart(db, req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  const addCartSchema = z.object({
    dishId: z.string().min(1),
    quantity: z.number().int().min(1).max(50).optional().default(1),
    replaceCartIfDifferentRestaurant: z.boolean().optional().default(false),
  });

  app.post('/api/cart/items', auth, (req: AuthedRequest, res) => {
    try {
      const body = addCartSchema.parse(req.body);
      const cart = addToCart(db, req.user!, body.dishId, body.quantity, {
        replaceCartIfDifferentRestaurant: body.replaceCartIfDifferentRestaurant,
      });
      res.json(cart);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  const updateCartSchema = z.object({
    quantity: z.number().int().min(0).max(50),
  });

  app.patch('/api/cart/items/:dishId', auth, (req: AuthedRequest, res) => {
    try {
      const body = updateCartSchema.parse(req.body);
      const cart = setCartItemQuantity(db, req.user!, String(req.params.dishId), body.quantity);
      res.json(cart);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/cart', auth, (req: AuthedRequest, res) => {
    try {
      res.json(clearCart(db, req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/orders/preview', auth, (req: AuthedRequest, res) => {
    try {
      const address = typeof req.body?.deliveryAddress === 'string' ? req.body.deliveryAddress : undefined;
      res.json(previewOrder(db, req.user!, address));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  const placeOrderSchema = z.object({
    confirmationId: z.string().min(1),
    highValueConfirmed: z.boolean().optional().default(false),
    deliveryAddress: z.string().optional(),
  });

  app.post('/api/orders', auth, (req: AuthedRequest, res) => {
    try {
      const body = placeOrderSchema.parse(req.body);
      const order = placeOrder(db, req.user!, body.confirmationId, {
        highValueConfirmed: body.highValueConfirmed,
        overrideAddress: body.deliveryAddress,
      });
      res.status(201).json(order);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/orders', auth, (req: AuthedRequest, res) => {
    try {
      const orders = listOrders(db, req.user!, req.query.limit ? Number(req.query.limit) : 20);
      res.json({ count: orders.length, orders });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/orders/:id', auth, (req: AuthedRequest, res) => {
    try {
      res.json(getOrder(db, req.user!, String(req.params.id)));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/orders/:id/cancel', auth, (req: AuthedRequest, res) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      res.json(cancelOrder(db, req.user!, String(req.params.id), reason));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/orders/:id/advance', auth, (req: AuthedRequest, res) => {
    try {
      const order = getOrder(db, req.user!, String(req.params.id));
      const target = typeof req.body?.status === 'string' ? (req.body.status as OrderStatus) : undefined;
      const updated = advanceOrderStatus(db, order.id, target);
      if (!updated) {
        res.status(409).json({ error: `Order ${order.id} cannot be advanced from ${order.status}.` });
        return;
      }
      res.json(updated);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // G2: Preference memory from past orders
  app.get('/api/preferences', auth, (req: AuthedRequest, res) => {
    try {
      res.json(getUserPreferences(db, req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Bonus: Time-of-day + live weather suggestions (Open-Meteo, zero API key)
  app.get('/api/suggestions', auth, async (req: AuthedRequest, res) => {
    try {
      const user = req.user!;
      const suggestion = await getWeatherAwareSuggestion(user.city, user.lat, user.lng);
      const prefs = getUserPreferences(db, user);
      res.json({
        ...suggestion,
        usual: prefs.favoriteDishes[0] ?? null,
      });
    } catch {
      const fallback = getTimeOfDaySuggestion();
      const prefs = getUserPreferences(db, req.user!);
      res.json({
        ...fallback,
        weather: null,
        usual: prefs.favoriteDishes[0] ?? null,
      });
    }
  });

  // Bonus: Group orders via shareable link
  app.post('/api/groups', auth, (req: AuthedRequest, res) => {
    try {
      const code = `GRP-${randomBytes(3).toString('hex').toUpperCase()}`;
      const title = String(req.body?.title ?? `${req.user!.name}'s Group Order`).slice(0, 80);
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO group_orders (code, host_user_id, restaurant_id, title, items_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(code, req.user!.id, null, title, '[]', now);
      res.status(201).json({ code, title, items: [], createdAt: now });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/groups/:code', (req, res) => {
    const row = db
      .prepare('SELECT * FROM group_orders WHERE code = ?')
      .get(String(req.params.code).toUpperCase()) as
      | { code: string; title: string; restaurant_id: string | null; items_json: string; created_at: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Group order not found' });
      return;
    }
    res.json({
      code: row.code,
      title: row.title,
      restaurantId: row.restaurant_id,
      items: JSON.parse(row.items_json || '[]'),
      createdAt: row.created_at,
    });
  });

  app.post('/api/groups/:code/items', (req, res) => {
    const code = String(req.params.code).toUpperCase();
    const row = db
      .prepare('SELECT * FROM group_orders WHERE code = ?')
      .get(code) as { code: string; title: string; items_json: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Group order not found' });
      return;
    }
    const items = JSON.parse(row.items_json || '[]') as Array<{
      addedBy: string;
      dishName: string;
      quantity: number;
    }>;
    const addedBy = String(req.body?.addedBy ?? 'Guest').slice(0, 40);
    const dishName = String(req.body?.dishName ?? '').trim().slice(0, 80);
    const quantity = Math.max(1, Math.min(20, Number(req.body?.quantity ?? 1)));
    if (!dishName) {
      res.status(400).json({ error: 'dishName is required' });
      return;
    }
    items.push({ addedBy, dishName, quantity });
    db.prepare('UPDATE group_orders SET items_json = ? WHERE code = ?').run(JSON.stringify(items), code);
    res.json({ code, title: row.title, items });
  });

  // G3: Live order tracking & cart SSE stream
  app.get('/api/events', auth, (req: AuthedRequest, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(
      `event: connected\ndata: ${JSON.stringify({ type: 'connected', userId: req.user!.id, timestamp: new Date().toISOString() })}\n\n`
    );
    eventHub.subscribe(req.user!.id, res);
  });

  // Genie Agent endpoints (G1 streaming SSE + tool-call trace)
  function getOrCreateChatSession(userId: string): { id: string; state: GenieSessionState } {
    const existing = db
      .prepare('SELECT id, state_json FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(userId) as { id: string; state_json: string } | undefined;
    if (existing) {
      return { id: existing.id, state: JSON.parse(existing.state_json || '{}') as GenieSessionState };
    }
    const id = `SES_${randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO chat_sessions (id, user_id, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, userId, '{}', now, now);
    return { id, state: {} };
  }

  app.get('/api/genie/history', auth, (req: AuthedRequest, res) => {
    const session = getOrCreateChatSession(req.user!.id);
    const rows = db
      .prepare(
        'SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC LIMIT 100'
      )
      .all(session.id) as unknown as Array<{
      id: string;
      role: 'user' | 'assistant';
      content: string;
      tool_calls_json: string | null;
      preview_json: string | null;
      active_order_json: string | null;
      created_at: string;
    }>;

    const llm = getActiveLlmProvider();
    res.json({
      sessionId: session.id,
      engine: llm.provider,
      model: llm.model,
      messages: rows.map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        toolCalls: r.tool_calls_json ? JSON.parse(r.tool_calls_json) : undefined,
        preview: r.preview_json ? JSON.parse(r.preview_json) : null,
        activeOrder: r.active_order_json ? (JSON.parse(r.active_order_json) as OrderRecord) : null,
        createdAt: r.created_at,
      })),
    });
  });

  app.post('/api/genie/reset', auth, (req: AuthedRequest, res) => {
    const session = getOrCreateChatSession(req.user!.id);
    db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(session.id);
    db.prepare('UPDATE chat_sessions SET state_json = ?, updated_at = ? WHERE id = ?').run(
      '{}',
      new Date().toISOString(),
      session.id
    );
    res.json({ ok: true, sessionId: session.id });
  });

  app.post('/api/genie/chat', auth, async (req: AuthedRequest, res: Response) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const user = req.user!;
    const session = getOrCreateChatSession(user.id);
    const nowUser = new Date().toISOString();
    const userMsgId = `MSG_${randomBytes(5).toString('hex')}`;

    const historyRows = db
      .prepare('SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC LIMIT 12')
      .all(session.id) as unknown as Array<{ role: 'user' | 'assistant'; content: string }>;

    db.prepare(
      'INSERT INTO chat_messages (id, session_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(userMsgId, session.id, user.id, 'user', message, nowUser);

    const selfBase =
      options.getSelfBaseUrl?.() ??
      `${req.protocol}://${req.get('host')}`;
    const mcpUrl = `${selfBase.replace(/\/$/, '')}/mcp`;

    const wantsStream = req.headers.accept?.includes('text/event-stream') || req.query.stream !== 'false';
    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
    }

    const sendSse = (type: string, data: unknown) => {
      if (wantsStream) {
        res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const result = await runGenieTurn({
        db,
        user,
        message,
        mcpUrl,
        bearerToken: req.bearerToken!,
        state: session.state,
        history: historyRows,
        onEvent: (ev) => sendSse(ev.type, ev.data),
      });

      const assistantMsgId = `MSG_${randomBytes(5).toString('hex')}`;
      const nowAsst = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_messages (
          id, session_id, user_id, role, content, tool_calls_json, preview_json, active_order_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        assistantMsgId,
        session.id,
        user.id,
        'assistant',
        result.reply,
        JSON.stringify(result.toolCalls),
        result.preview ? JSON.stringify(result.preview) : null,
        result.activeOrder ? JSON.stringify(result.activeOrder) : null,
        nowAsst
      );
      db.prepare('UPDATE chat_sessions SET state_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(result.state),
        nowAsst,
        session.id
      );

      const cart = getCart(db, user);
      const donePayload = {
        messageId: assistantMsgId,
        reply: result.reply,
        toolCalls: result.toolCalls,
        preview: result.preview,
        activeOrder: result.activeOrder,
        cart,
        engine: result.engine,
        model: result.model,
        latencyMs: result.latencyMs,
        estimatedCostUsd: result.estimatedCostUsd,
      };

      if (wantsStream) {
        sendSse('done', donePayload);
        res.end();
      } else {
        res.json(donePayload);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent error';
      if (wantsStream) {
        sendSse('error', { error: msg });
        res.end();
      } else {
        res.status(500).json({ error: msg });
      }
    }
  });

  // REQUIRED CONTRACT: Remote Streamable HTTP MCP server at /mcp
  const mcpHandler = createMcpHttpHandler(db);
  app.all('/mcp', (req: Request, res: Response) => {
    void mcpHandler(req, res);
  });

  // Static web app hosting (built Vite bundle)
  const publicDir = path.resolve('dist/public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp') || req.path === '/health') {
        next();
        return;
      }
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  return app;
}
