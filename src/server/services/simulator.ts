import type { DatabaseSync } from 'node:sqlite';
import { ORDER_LIFECYCLE, type OrderRecord, type OrderStatus } from '../../shared/types.js';
import { CONFIG } from '../config.js';
import { eventHub } from './events.js';

const STATUS_NOTES: Record<OrderStatus, string> = {
  PLACED: 'Order confirmed and sent to restaurant.',
  ACCEPTED: 'Restaurant accepted your order and assigned a chef.',
  PREPARING: 'Your dishes are being cooked fresh right now.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order and is on the way!',
  DELIVERED: 'Order delivered. Enjoy your meal!',
  CANCELLED: 'Order cancelled.',
};

let simulatorTimer: ReturnType<typeof setInterval> | null = null;

export function advanceOrderStatus(
  db: DatabaseSync,
  orderId: string,
  targetStatus?: OrderStatus
): OrderRecord | null {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
    | {
        id: string;
        user_id: string;
        restaurant_id: string;
        restaurant_name: string;
        status: OrderStatus;
        items_json: string;
        subtotal: number;
        delivery_fee: number;
        gst: number;
        total: number;
        delivery_address: string;
        eta_minutes: number;
        status_history_json: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row || row.status === 'DELIVERED' || row.status === 'CANCELLED') return null;

  const idx = ORDER_LIFECYCLE.indexOf(row.status);
  const nextStatus = targetStatus ?? ORDER_LIFECYCLE[idx + 1];
  if (!nextStatus || nextStatus === row.status) return null;

  const now = new Date().toISOString();
  const history = JSON.parse(row.status_history_json || '[]') as Array<{
    status: OrderStatus;
    at: string;
    note?: string;
  }>;
  history.push({ status: nextStatus, at: now, note: STATUS_NOTES[nextStatus] });

  db.prepare(
    'UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?'
  ).run(nextStatus, JSON.stringify(history), now, row.id);

  const updated: OrderRecord = {
    id: row.id,
    userId: row.user_id,
    restaurantId: row.restaurant_id,
    restaurantName: row.restaurant_name,
    status: nextStatus,
    items: JSON.parse(row.items_json || '[]'),
    subtotal: row.subtotal,
    deliveryFee: row.delivery_fee,
    gst: row.gst,
    total: row.total,
    deliveryAddress: row.delivery_address,
    etaMinutes: Math.max(0, row.eta_minutes - (idx + 1) * 5),
    createdAt: row.created_at,
    updatedAt: now,
    statusHistory: history,
  };

  eventHub.emit(row.user_id, 'order_update', updated);
  return updated;
}

export function startOrderSimulator(db: DatabaseSync, intervalMs = CONFIG.orderSimIntervalMs): void {
  if (simulatorTimer || intervalMs <= 0) return;

  simulatorTimer = setInterval(() => {
    try {
      const active = db
        .prepare(
          `SELECT id, updated_at FROM orders
           WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')`
        )
        .all() as unknown as Array<{ id: string; updated_at: string }>;

      const cutoff = Date.now() - Math.max(3000, intervalMs - 500);
      for (const order of active) {
        if (new Date(order.updated_at).getTime() <= cutoff) {
          advanceOrderStatus(db, order.id);
        }
      }
    } catch (err) {
      console.error('Order simulator tick error:', err);
    }
  }, Math.max(2500, Math.min(intervalMs, 5000)));
  simulatorTimer.unref?.();
}

export function stopOrderSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
