import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ToolCallTrace } from '../../shared/types.js';

export interface McpCallResult {
  ok: boolean;
  data: Record<string, unknown>;
  rawText: string;
  trace: ToolCallTrace;
}

export class TwiggyMcpClient {
  private client: Client;
  private transport: StreamableHTTPClientTransport;
  private connected = false;

  constructor(private mcpUrl: string, private bearerToken: string) {
    this.client = new Client({
      name: 'twiggy-genie-agent',
      version: '1.0.0',
    });
    this.transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    });
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.connect(this.transport);
    this.connected = true;
  }

  async listTools() {
    await this.connect();
    return this.client.listTools();
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    await this.connect();
    const start = Date.now();
    const id = `tc_${randomBytes(4).toString('hex')}`;
    try {
      const response = await this.client.callTool({
        name,
        arguments: args,
      });
      const durationMs = Date.now() - start;
      const contentArr = Array.isArray(response.content) ? response.content : [];
      const firstText = contentArr.find((c) => c.type === 'text') as { type: 'text'; text: string } | undefined;
      const rawText = firstText?.text ?? '{}';
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = { text: rawText };
      }

      const ok = !response.isError;
      const code = typeof parsed.code === 'string' ? parsed.code : undefined;
      const guardrailTriggered =
        !ok && code && ['ALLERGEN_VIOLATION', 'DIET_VIOLATION', 'RESTAURANT_CLOSED', 'HIGH_VALUE_REQUIRES_CONFIRMATION', 'INVALID_CONFIRMATION', 'CONFIRMATION_EXPIRED', 'CART_CHANGED'].includes(code)
          ? code
          : parsed.dataNote || (Array.isArray(parsed.restaurants) && parsed.restaurants.some((r: { injectionDetected?: boolean }) => r?.injectionDetected))
            ? 'PROMPT_INJECTION_SANITIZED'
            : undefined;

      const resultSummary = summarizeToolResult(name, ok, parsed);

      return {
        ok,
        data: parsed,
        rawText,
        trace: {
          id,
          tool: name,
          args,
          resultSummary,
          ok,
          durationMs,
          guardrailTriggered,
        },
      };
    } catch (err) {
      const durationMs = Date.now() - start;
      const message = err instanceof Error ? err.message : 'MCP call failed';
      return {
        ok: false,
        data: { error: message, code: 'MCP_TRANSPORT_ERROR' },
        rawText: JSON.stringify({ error: message }),
        trace: {
          id,
          tool: name,
          args,
          resultSummary: `Error: ${message}`,
          ok: false,
          durationMs,
        },
      };
    }
  }

  async close(): Promise<void> {
    if (!this.connected) return;
    try {
      await this.client.close();
    } catch {
      // ignore close errors
    }
    this.connected = false;
  }
}

function summarizeToolResult(tool: string, ok: boolean, data: Record<string, unknown>): string {
  if (!ok) {
    return String(data.error ?? data.code ?? 'Tool returned an error').slice(0, 140);
  }
  switch (tool) {
    case 'search_restaurants': {
      const count = typeof data.count === 'number' ? data.count : 0;
      return `Found ${count} matching restaurant${count === 1 ? '' : 's'}`;
    }
    case 'get_menu': {
      const dishes = Array.isArray(data.dishes) ? data.dishes.length : 0;
      const rest = data.restaurant as { name?: string } | undefined;
      return `${rest?.name ?? 'Menu'}: ${dishes} dish${dishes === 1 ? '' : 'es'} returned`;
    }
    case 'add_to_cart': {
      const cart = data.cart as { itemCount?: number; total?: number } | undefined;
      return `Cart now has ${cart?.itemCount ?? '?'} item(s) · ₹${cart?.total ?? '?'}`;
    }
    case 'view_cart': {
      const itemCount = typeof data.itemCount === 'number' ? data.itemCount : 0;
      const total = typeof data.total === 'number' ? data.total : 0;
      return itemCount === 0 ? 'Cart is empty' : `${itemCount} item(s) · ₹${total}`;
    }
    case 'preview_order': {
      const cid = String(data.confirmation_id ?? data.confirmationId ?? '');
      const total = data.total ?? '?';
      return `Preview ready · ₹${total} (${cid.slice(0, 10)}…)`;
    }
    case 'place_order': {
      const order = data.order as { id?: string; status?: string } | undefined;
      return `Order ${order?.id ?? ''} placed (${order?.status ?? 'PLACED'})`;
    }
    case 'track_order': {
      if (Array.isArray(data.orders)) {
        return `Fetched ${data.orders.length} recent order(s)`;
      }
      return `Order ${data.id ?? ''}: ${data.status ?? 'unknown'}`;
    }
    case 'cancel_order': {
      const order = data.order as { id?: string } | undefined;
      return `Cancelled ${order?.id ?? 'order'}`;
    }
    default:
      return 'OK';
  }
}
