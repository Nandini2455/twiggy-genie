export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
  createdAt: string;
}

export interface CartItem {
  dishId: string;
  restaurantId: string;
  restaurantName: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepMinutes: number;
}

export interface CartView {
  userId: string;
  items: CartItem[];
  restaurantId: string | null;
  restaurantName: string | null;
  itemCount: number;
  subtotal: number;
  deliveryFee: number;
  gst: number;
  total: number;
  etaMinutes: number | null;
  requiresHighValueConfirmation: boolean;
  warnings: string[];
}

export interface OrderPreview {
  confirmationId: string;
  expiresAt: string;
  cartHash: string;
  restaurantId: string;
  restaurantName: string;
  deliveryAddress: string;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  gst: number;
  total: number;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
  highValueThreshold: number;
  budgetExceeded: boolean;
  userBudget: number;
  warnings: string[];
}

export interface OrderRecord {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  status: OrderStatus;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  gst: number;
  total: number;
  deliveryAddress: string;
  etaMinutes: number;
  createdAt: string;
  updatedAt: string;
  statusHistory: Array<{ status: OrderStatus; at: string; note?: string }>;
}

export interface ToolCallTrace {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  resultSummary: string;
  ok: boolean;
  durationMs: number;
  guardrailTriggered?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCallTrace[];
  preview?: OrderPreview | null;
  activeOrder?: OrderRecord | null;
  createdAt: string;
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  safeDescription?: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  distanceKm?: number;
  etaMinutes?: number;
  injectionDetected?: boolean;
  matchingDishCount?: number;
  minDishPrice?: number | null;
}

export interface MenuDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
  etaMinutes: number;
  safeForUser: boolean;
  blockedReason?: string;
}

export const TOKEN_KEY = 'twiggy_token';

export async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export interface StreamHandlers {
  onStatus?: (msg: string) => void;
  onToolStart?: (tool: string, args: Record<string, unknown>) => void;
  onToolEnd?: (trace: ToolCallTrace) => void;
  onDelta?: (text: string) => void;
  onPreview?: (preview: OrderPreview) => void;
  onOrder?: (order: OrderRecord) => void;
  onDone?: (payload: {
    messageId: string;
    reply: string;
    toolCalls: ToolCallTrace[];
    preview: OrderPreview | null;
    activeOrder: OrderRecord | null;
    cart: CartView;
    engine: string;
    model: string;
    latencyMs: number;
  }) => void;
  onError?: (err: string) => void;
}

export async function streamGenieChat(
  token: string,
  message: string,
  handlers: StreamHandlers
): Promise<void> {
  const res = await fetch('/api/genie/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message }),
  });

  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    handlers.onError?.((data as { error?: string }).error ?? `Chat request failed (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';

    for (const block of events) {
      const lines = block.split('\n');
      let eventType = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        continue;
      }

      switch (eventType) {
        case 'status':
          handlers.onStatus?.(String(parsed.message ?? ''));
          break;
        case 'tool_start':
          handlers.onToolStart?.(String(parsed.tool ?? ''), (parsed.args as Record<string, unknown>) ?? {});
          break;
        case 'tool_end':
          handlers.onToolEnd?.(parsed as unknown as ToolCallTrace);
          break;
        case 'delta':
          handlers.onDelta?.(String(parsed.text ?? ''));
          break;
        case 'preview':
          handlers.onPreview?.(parsed as unknown as OrderPreview);
          break;
        case 'order':
          handlers.onOrder?.(parsed as unknown as OrderRecord);
          break;
        case 'done':
          handlers.onDone?.(parsed as Parameters<NonNullable<StreamHandlers['onDone']>>[0]);
          break;
        case 'error':
          handlers.onError?.(String(parsed.error ?? 'Unknown error'));
          break;
      }
    }
  }
}
