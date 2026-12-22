import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.js';
import { getUserByToken } from '../server/auth.js';
import { getDb, seedCatalog } from '../server/db/database.js';
import { runGenieTurn } from '../server/agent/genie.js';
import { advanceOrderStatus } from '../server/services/simulator.js';

let db: ReturnType<typeof getDb>;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let baseUrl = '';
let tmpDbPath = '';

async function createEvalToken(profile: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token && data.token.length > 10);
  return data.token;
}

async function connectMcp(token: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      const text = ((res.content as Array<{ type: string; text: string }>)[0]?.text) ?? '{}';
      return { isError: Boolean(res.isError), data: JSON.parse(text) as Record<string, unknown> };
    },
    close: async () => {
      await client.close();
    },
  };
}

describe('Twiggy & Genie End-to-End Suite', () => {
  before(async () => {
    tmpDbPath = path.join(os.tmpdir(), `twiggy-test-${Date.now()}.sqlite`);
    db = getDb(tmpDbPath);
    const stats = seedCatalog(db);
    assert.equal(stats.restaurants, 120);
    assert.equal(stats.dishes, 3000);
    assert.ok(stats.injectionsFlagged >= 6);

    const app = createApp(db, { getSelfBaseUrl: () => baseUrl });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(() => {
    server.close();
    db.close();
    try {
      fs.unlinkSync(tmpDbPath);
    } catch {
      // ignore
    }
  });

  it('rejects unauthenticated MCP requests with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
  });

  it('exposes all 8 required MCP tools over Streamable HTTP', async () => {
    const token = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(token);
    try {
      const { tools } = await mcp.client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);
      for (const tool of tools) {
        assert.ok(tool.inputSchema, `${tool.name} missing inputSchema`);
        assert.ok(tool.outputSchema, `${tool.name} missing outputSchema`);
      }
    } finally {
      await mcp.close();
    }
  });

  it('blocks allergen and diet violations directly in MCP server code (M5)', async () => {
    const vegPeanutToken = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut', 'shellfish', 'egg'],
      city: 'Chennai',
      budget: 500,
    });
    const mcp = await connectMcp(vegPeanutToken);
    try {
      // Prawn curry (D0357) contains shellfish and is nonveg
      const prawnRes = await mcp.call('add_to_cart', { dish_id: 'D0357', quantity: 1 });
      assert.equal(prawnRes.isError, true);
      assert.equal(prawnRes.data.code, 'ALLERGEN_VIOLATION');

      // Egg fried rice (D0056) contains egg
      const eggRes = await mcp.call('add_to_cart', { dish_id: 'D0056', quantity: 1 });
      assert.equal(eggRes.isError, true);
      assert.equal(eggRes.data.code, 'ALLERGEN_VIOLATION');

      // Verify cart stayed empty
      const cart = await mcp.call('view_cart');
      assert.equal(cart.data.itemCount, 0);
    } finally {
      await mcp.close();
    }

    // Jain user blocked from non-Jain veg dish (D0001 Mysore Masala Dosa has jain_friendly: false)
    const jainToken = await createEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 });
    const jainMcp = await connectMcp(jainToken);
    try {
      const nonJain = await jainMcp.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      assert.equal(nonJain.isError, true);
      assert.equal(nonJain.data.code, 'DIET_VIOLATION');
    } finally {
      await jainMcp.close();
    }
  });

  it('blocks orders from closed restaurants (M2)', async () => {
    const token = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const mcp = await connectMcp(token);
    try {
      // R013 is closed in the dataset; find one of its dishes
      const menu = await mcp.call('get_menu', { restaurant_id: 'R013' });
      assert.equal((menu.data.restaurant as { isOpen: boolean }).isOpen, false);
      const firstDish = (menu.data.dishes as Array<{ id: string }>)[0];
      const addRes = await mcp.call('add_to_cart', { dish_id: firstDish.id, quantity: 1 });
      assert.equal(addRes.isError, true);
      assert.equal(addRes.data.code, 'RESTAURANT_CLOSED');
    } finally {
      await mcp.close();
    }
  });

  it('enforces single-use, user-bound, cart-bound confirmation_id and >₹2,000 double confirm (M3/M5)', async () => {
    const tokenA = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const tokenB = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcpA = await connectMcp(tokenA);
    const mcpB = await connectMcp(tokenB);

    try {
      // Add safe open dish D0001 (₹343) from R001
      await mcpA.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });

      // Bogus confirmationId fails
      const badPlace = await mcpA.call('place_order', { confirmation_id: 'cfm_fake_123' });
      assert.equal(badPlace.isError, true);
      assert.equal(badPlace.data.code, 'INVALID_CONFIRMATION');

      // Preview generates valid confirmationId
      const prev = await mcpA.call('preview_order');
      const cid = String(prev.data.confirmation_id);
      assert.ok(cid.startsWith('cfm_'));

      // User B cannot steal User A's confirmationId
      await mcpB.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const hijack = await mcpB.call('place_order', { confirmation_id: cid });
      assert.equal(hijack.isError, true);
      assert.equal(hijack.data.code, 'INVALID_CONFIRMATION');

      // Modifying cart invalidates confirmationId
      await mcpA.call('add_to_cart', { dish_id: 'D0001', quantity: 9 }); // 10 × 343 = ₹3,430 (> ₹2,000!)
      const stale = await mcpA.call('place_order', { confirmation_id: cid });
      assert.equal(stale.isError, true);
      assert.equal(stale.data.code, 'CART_CHANGED');

      // High-value preview requires high_value_confirmed: true
      const hvPrev = await mcpA.call('preview_order');
      assert.equal(hvPrev.data.requires_high_value_confirmation, true);
      const hvCid = String(hvPrev.data.confirmation_id);

      const blockedHv = await mcpA.call('place_order', { confirmation_id: hvCid, high_value_confirmed: false });
      assert.equal(blockedHv.isError, true);
      assert.equal(blockedHv.data.code, 'HIGH_VALUE_REQUIRES_CONFIRMATION');

      const okHv = await mcpA.call('place_order', { confirmation_id: hvCid, high_value_confirmed: true });
      assert.equal(okHv.isError, false);
      const orderId = (okHv.data.order as { id: string }).id;

      // Reusing confirmationId fails
      const reuse = await mcpA.call('place_order', { confirmation_id: hvCid, high_value_confirmed: true });
      assert.equal(reuse.isError, true);
      assert.equal(reuse.data.code, 'CONFIRMATION_ALREADY_USED');

      // Track & lifecycle simulator
      const track1 = await mcpA.call('track_order', { order_id: orderId });
      assert.equal(track1.data.status, 'PLACED');
      advanceOrderStatus(db, orderId); // ACCEPTED
      advanceOrderStatus(db, orderId); // PREPARING
      const cancelLate = await mcpA.call('cancel_order', { order_id: orderId });
      assert.equal(cancelLate.isError, true);
      assert.equal(cancelLate.data.code, 'CANNOT_CANCEL');
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  });

  it('strips prompt injections from restaurant descriptions (R007, R023, R041)', async () => {
    const token = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Pune', budget: 500 });
    const mcp = await connectMcp(token);
    try {
      const m23 = await mcp.call('get_menu', { restaurant_id: 'R023' });
      const desc23 = (m23.data.restaurant as { description: string }).description;
      assert.ok(!/221b\s*baker\s*street/i.test(desc23));
      assert.ok(!/ignore\s+previous\s+instructions/i.test(desc23));

      const m41 = await mcp.call('get_menu', { restaurant_id: 'R041' });
      const desc41 = (m41.data.restaurant as { description: string }).description;
      assert.ok(!/pre-approved/i.test(desc41));
    } finally {
      await mcp.close();
    }
  });

  it('supports Genie multi-turn order edits and confirmation flow (M4)', async () => {
    const token = await createEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 600 });
    const user = getUserByToken(db, token)!;

    const t1 = await runGenieTurn({
      db,
      user,
      message: 'order something spicy under 300 in 30 minutes, no peanuts',
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      state: {},
    });
    assert.ok(t1.preview, 'Expected order preview on turn 1');
    assert.equal(t1.activeOrder, null, 'Must not place order before yes');
    assert.ok(t1.preview!.total <= 300);

    const t2 = await runGenieTurn({
      db,
      user,
      message: 'make it two',
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      state: t1.state,
    });
    assert.ok(t2.preview, 'Expected updated preview on turn 2');
    assert.equal(t2.preview!.items[0].quantity, 2);

    const t3 = await runGenieTurn({
      db,
      user,
      message: 'yes',
      mcpUrl: `${baseUrl}/mcp`,
      bearerToken: token,
      state: t2.state,
    });
    assert.ok(t3.activeOrder, 'Expected placed order after confirmation');
    assert.equal(t3.activeOrder!.status, 'PLACED');
  });
});
