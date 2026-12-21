import type { Response } from 'express';

export interface UserEvent {
  type: 'order_update' | 'cart_update' | 'connected';
  payload: unknown;
  timestamp: string;
}

class UserEventHub {
  private clients = new Map<string, Set<Response>>();

  subscribe(userId: string, res: Response): () => void {
    let set = this.clients.get(userId);
    if (!set) {
      set = new Set();
      this.clients.set(userId, set);
    }
    set.add(res);

    const ping = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        this.unsubscribe(userId, res);
      }
    }, 20000);
    ping.unref?.();

    const cleanup = () => {
      clearInterval(ping);
      this.unsubscribe(userId, res);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    return cleanup;
  }

  unsubscribe(userId: string, res: Response): void {
    const set = this.clients.get(userId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.clients.delete(userId);
  }

  emit(userId: string, type: UserEvent['type'], payload: unknown): void {
    const set = this.clients.get(userId);
    if (!set || set.size === 0) return;
    const event: UserEvent = {
      type,
      payload,
      timestamp: new Date().toISOString(),
    };
    const chunk = `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of set) {
      try {
        res.write(chunk);
      } catch {
        set.delete(res);
      }
    }
  }
}

export const eventHub = new UserEventHub();
