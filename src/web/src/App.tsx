import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Flame,
  KeyRound,
  Link2,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  Users,
  Utensils,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  apiFetch,
  type CartView,
  type ChatMessage,
  type Diet,
  type MenuDish,
  type OrderPreview,
  type OrderRecord,
  type RestaurantItem,
  streamGenieChat,
  TOKEN_KEY,
  type ToolCallTrace,
  type UserProfile,
} from './api';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGEN_OPTIONS = ['peanut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'tree_nut'];
const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

const QUICK_PROMPTS = [
  'Order something spicy under 300 that arrives in 30 minutes, no peanuts',
  'Get me a light jain lunch',
  'Order 10 paneer biryanis for the office',
  'Order from Spice House 7, whatever they recommend',
  'Make it two',
  'Swap for something less spicy',
];

function renderSimpleMarkdown(text: string): React.ReactNode {
  const lines = text.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];

  const flushList = (keyBase: number) => {
    if (listItems.length > 0) {
      elements.push(<ul key={`ul-${keyBase}`}>{listItems}</ul>);
      listItems = [];
    }
  };

  const inlineFormat = (line: string): React.ReactNode => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={idx}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return <code key={idx}>{part.slice(1, -1)}</code>;
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return <em key={idx}>{part.slice(1, -1)}</em>;
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) {
      flushList(i);
      return;
    }
    if (line.startsWith('### ')) {
      flushList(i);
      elements.push(<h3 key={i}>{inlineFormat(line.slice(4))}</h3>);
      return;
    }
    if (line.startsWith('> ')) {
      flushList(i);
      elements.push(<blockquote key={i}>{inlineFormat(line.slice(2))}</blockquote>);
      return;
    }
    if (line.startsWith('- ')) {
      listItems.push(<li key={i}>{inlineFormat(line.slice(2))}</li>);
      return;
    }
    flushList(i);
    elements.push(
      <p key={i} style={{ margin: '0 0 8px' }}>
        {inlineFormat(line)}
      </p>
    );
  });
  flushList(lines.length);
  return elements;
}

function ToolTraceCard({ trace }: { trace: ToolCallTrace }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="trace-item">
      <button type="button" className="trace-head" onClick={() => setOpen((o) => !o)}>
        <span className="trace-head-left">
          {trace.guardrailTriggered ? (
            <ShieldAlert size={14} color="#b45309" />
          ) : trace.ok ? (
            <CheckCircle2 size={14} color="#157a4c" />
          ) : (
            <AlertTriangle size={14} color="#be123c" />
          )}
          <span className="trace-tool-name">{trace.tool}</span>
          <span className="trace-summary">{trace.resultSummary}</span>
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {trace.guardrailTriggered && (
            <span className="badge badge-warn">{trace.guardrailTriggered}</span>
          )}
          <span style={{ fontSize: 10.5, color: '#8a7f74' }}>{trace.durationMs}ms</span>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </button>
      {open && (
        <div className="trace-body">
          <strong>Args:</strong> {JSON.stringify(trace.args, null, 2)}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loadingAuth, setLoadingAuth] = useState<boolean>(Boolean(token));

  // App state
  const [view, setView] = useState<'chat' | 'explore'>('chat');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [engineInfo, setEngineInfo] = useState<{ engine: string; model: string }>({
    engine: 'local-planner',
    model: 'twiggy-deterministic-mcp-v1',
  });
  const [suggestion, setSuggestion] = useState<{
    mealPeriod: string;
    headline: string;
    suggestedQueries: string[];
    weather?: { temperatureC: number; condition: string; isRainy: boolean } | null;
    usual: { dishId: string; name: string; restaurantName: string } | null;
  } | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);

  // Chat streaming state
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveTraces, setLiveTraces] = useState<ToolCallTrace[]>([]);
  const [liveDraft, setLiveDraft] = useState('');
  const [recording, setRecording] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<unknown>(null);

  // Explore view state
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [selectedRest, setSelectedRest] = useState<RestaurantItem | null>(null);
  const [menuDishes, setMenuDishes] = useState<MenuDish[]>([]);
  const [restFilter, setRestFilter] = useState({ q: '', cuisine: '', maxPrice: '' });

  // Modals
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showMcpModal, setShowMcpModal] = useState(false);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupOrder, setGroupOrder] = useState<{ code: string; title: string; items: Array<{ addedBy: string; dishName: string; quantity: number }> } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMsgId(null);
  }, []);

  const speakText = useCallback((msgId: string, rawText: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      showToast('Speech-out is not supported in this browser.');
      return;
    }
    if (speakingMsgId === msgId) {
      stopSpeaking();
      return;
    }
    const clean = rawText
      .replace(/[#>*_`~]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    utter.rate = 1.02;
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    setSpeakingMsgId(msgId);
    window.speechSynthesis.speak(utter);
  }, [speakingMsgId, stopSpeaking, showToast]);

  const loadWorkspace = useCallback(async (activeToken: string) => {
    const [meRes, cartRes, ordRes, histRes, sugRes] = await Promise.all([
      apiFetch<{ user: UserProfile }>('/api/auth/me', {}, activeToken),
      apiFetch<CartView>('/api/cart', {}, activeToken),
      apiFetch<{ orders: OrderRecord[] }>('/api/orders', {}, activeToken),
      apiFetch<{ messages: ChatMessage[]; engine: string; model: string }>('/api/genie/history', {}, activeToken),
      apiFetch<{
        mealPeriod: string;
        headline: string;
        suggestedQueries: string[];
        usual: { dishId: string; name: string; restaurantName: string } | null;
      }>('/api/suggestions', {}, activeToken),
    ]);
    setUser(meRes.user);
    setCart(cartRes);
    setOrders(ordRes.orders);
    setMessages(histRes.messages);
    setEngineInfo({ engine: histRes.engine, model: histRes.model });
    setSuggestion(sugRes);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoadingAuth(false);
      return;
    }
    loadWorkspace(token)
      .catch(() => {
        localStorage.removeItem(TOKEN_KEY);
        setToken(null);
        setUser(null);
      })
      .finally(() => setLoadingAuth(false));
  }, [token, loadWorkspace]);

  // Live SSE for order status & cart updates (G3)
  useEffect(() => {
    if (!token || !user) return;
    const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    es.addEventListener('connected', () => setLiveConnected(true));
    es.addEventListener('order_update', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { payload: OrderRecord };
        const updated = parsed.payload;
        setOrders((prev) => {
          const idx = prev.findIndex((o) => o.id === updated.id);
          if (idx === -1) return [updated, ...prev];
          const copy = [...prev];
          copy[idx] = updated;
          return copy;
        });
        showToast(`Order ${updated.id} → ${updated.status}`);
      } catch {
        // ignore
      }
    });
    es.addEventListener('cart_update', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { payload: CartView };
        setCart(parsed.payload);
      } catch {
        // ignore
      }
    });
    es.onerror = () => setLiveConnected(false);
    return () => {
      es.close();
      setLiveConnected(false);
    };
  }, [token, user, showToast]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveDraft, liveTraces]);

  const loadRestaurants = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams();
    if (restFilter.q) params.set('q', restFilter.q);
    if (restFilter.cuisine) params.set('cuisine', restFilter.cuisine);
    if (restFilter.maxPrice) params.set('maxPrice', restFilter.maxPrice);
    params.set('limit', '24');
    const res = await apiFetch<{ restaurants: RestaurantItem[] }>(`/api/restaurants?${params.toString()}`, {}, token);
    setRestaurants(res.restaurants);
  }, [token, restFilter]);

  useEffect(() => {
    if (view === 'explore' && token && user) {
      void loadRestaurants();
    }
  }, [view, token, user, loadRestaurants]);

  const openMenu = async (rest: RestaurantItem) => {
    if (!token) return;
    setSelectedRest(rest);
    const res = await apiFetch<{ dishes: MenuDish[] }>(`/api/restaurants/${rest.id}/menu`, {}, token);
    setMenuDishes(res.dishes);
  };

  const handleDirectAdd = async (dish: MenuDish) => {
    if (!token) return;
    try {
      const updated = await apiFetch<CartView>(
        '/api/cart/items',
        {
          method: 'POST',
          body: JSON.stringify({ dishId: dish.id, quantity: 1, replaceCartIfDifferentRestaurant: true }),
        },
        token
      );
      setCart(updated);
      showToast(`Added ${dish.name} to cart`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Blocked by safety guardrail');
    }
  };

  const handleQty = async (dishId: string, qty: number) => {
    if (!token) return;
    try {
      const updated = await apiFetch<CartView>(
        `/api/cart/items/${dishId}`,
        { method: 'PATCH', body: JSON.stringify({ quantity: qty }) },
        token
      );
      setCart(updated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update cart');
    }
  };

  const handleSend = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !token || sending) return;
    setView('chat');
    setInput('');
    setSending(true);
    setLiveTraces([]);
    setLiveDraft('');

    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);

    await streamGenieChat(token, text, {
      onToolEnd: (trace) => setLiveTraces((prev) => [...prev, trace]),
      onDelta: (chunk) => setLiveDraft((prev) => prev + chunk),
      onDone: (payload) => {
        setMessages((prev) => [
          ...prev,
          {
            id: payload.messageId,
            role: 'assistant',
            content: payload.reply,
            toolCalls: payload.toolCalls,
            preview: payload.preview,
            activeOrder: payload.activeOrder,
            createdAt: new Date().toISOString(),
          },
        ]);
        if (autoSpeak) {
          speakText(payload.messageId, payload.reply);
        }
        setCart(payload.cart);
        setEngineInfo({ engine: payload.engine, model: payload.model });
        if (payload.activeOrder) {
          setOrders((prev) => [payload.activeOrder!, ...prev.filter((o) => o.id !== payload.activeOrder!.id)]);
        }
        setLiveTraces([]);
        setLiveDraft('');
        setSending(false);
      },
      onError: (err) => {
        showToast(err);
        setLiveTraces([]);
        setLiveDraft('');
        setSending(false);
      },
    });
  };

  const handleVoiceToggle = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      showToast('Voice input is not supported in this browser (try Chrome/Edge).');
      return;
    }
    if (recording && recognitionRef.current) {
      (recognitionRef.current as { stop: () => void }).stop();
      setRecording(false);
      return;
    }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInput(transcript);
        showToast(`Heard: "${transcript}"`);
      }
    };
    rec.onend = () => setRecording(false);
    rec.onerror = () => {
      setRecording(false);
      showToast('Voice capture cancelled.');
    };
    recognitionRef.current = rec;
    setRecording(true);
    rec.start();
  };

  const handleResetChat = async () => {
    if (!token) return;
    await apiFetch('/api/genie/reset', { method: 'POST' }, token);
    setMessages([]);
    showToast('Started a fresh Genie conversation');
  };

  const handleLogout = async () => {
    if (token) {
      await apiFetch('/api/auth/logout', { method: 'POST' }, token).catch(() => {});
    }
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!token) return;
    try {
      const updated = await apiFetch<OrderRecord>(`/api/orders/${orderId}/cancel`, { method: 'POST' }, token);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      showToast(`Cancelled order ${orderId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot cancel order');
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    if (!token) return;
    try {
      const updated = await apiFetch<OrderRecord>(`/api/orders/${orderId}/advance`, { method: 'POST' }, token);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot advance status');
    }
  };

  const handleCreateGroup = async () => {
    if (!token) return;
    const res = await apiFetch<{ code: string; title: string; items: Array<{ addedBy: string; dishName: string; quantity: number }> }>(
      '/api/groups',
      { method: 'POST', body: JSON.stringify({ title: `${user?.name ?? 'Team'}'s Group Lunch` }) },
      token
    );
    setGroupOrder(res);
    setShowGroupModal(true);
  };

  // Public shareable group order route: /group/:code (no login required for friends)
  const groupRouteMatch =
    typeof window !== 'undefined' ? window.location.pathname.match(/^\/group\/([A-Za-z0-9-]+)\/?$/) : null;
  if (groupRouteMatch) {
    return <GroupJoinPage code={groupRouteMatch[1].toUpperCase()} />;
  }

  if (loadingAuth) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', color: '#5f564d' }}>
        Loading Twiggy &amp; Genie…
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthScreen
        onAuthed={(newToken, newUser) => {
          localStorage.setItem(TOKEN_KEY, newToken);
          setToken(newToken);
          setUser(newUser);
        }}
      />
    );
  }

  const latestPreviewMsgId = [...messages].reverse().find((m) => m.preview)?.id;

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-pill">
            <div className="brand-logo">
              <Utensils size={18} />
            </div>
            <span className="brand-wordmark">Twiggy</span>
            <span className="badge badge-warn" style={{ fontSize: 10 }}>GENIE MCP</span>
          </div>
          <nav className="view-switcher">
            <button
              type="button"
              className={`view-btn ${view === 'chat' ? 'active' : ''}`}
              onClick={() => setView('chat')}
            >
              <Sparkles size={14} /> Genie Chat
            </button>
            <button
              type="button"
              className={`view-btn ${view === 'explore' ? 'active' : ''}`}
              onClick={() => setView('explore')}
            >
              <Store size={14} /> Explore Menus
            </button>
          </nav>
        </div>

        <div className="topbar-right">
          <span className={`status-pill ${liveConnected ? 'live' : ''}`}>
            <span className="dot-live" style={{ opacity: liveConnected ? 1 : 0.35 }} />
            {liveConnected ? 'Live tracking on' : 'Connecting…'}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCreateGroup}>
            <Users size={13} /> Group Order
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowMcpModal(true)}>
            <KeyRound size={13} /> MCP Token
          </button>
          <button type="button" className="icon-btn" title="Log out" onClick={handleLogout}>
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* Left Rail */}
      <aside className="left-rail">
        <div className="rail-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Diner Profile</h3>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setShowProfileModal(true)}
            >
              Edit
            </button>
          </div>
          <div className="profile-card">
            <div className="profile-name">{user.name}</div>
            <div className="profile-meta">
              <MapPin size={12} /> {user.city} · Budget ₹{user.defaultBudget}
            </div>
            <div className="diet-badges">
              <span className="badge badge-safe">
                <ShieldCheck size={11} /> {user.diet.toUpperCase()}
              </span>
              {user.allergens.map((a) => (
                <span key={a} className="badge badge-danger">No {a}</span>
              ))}
              {user.allergens.length === 0 && (
                <span className="badge badge-neutral">No allergens</span>
              )}
            </div>
          </div>
        </div>

        {suggestion && (
          <div className="suggestion-banner">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <div className="meal-tag">{suggestion.mealPeriod} Pick</div>
              {suggestion.weather && (
                <span className="badge badge-info" style={{ fontSize: 10 }}>
                  {suggestion.weather.temperatureC}°C · {suggestion.weather.condition}
                </span>
              )}
            </div>
            <p>{suggestion.headline}</p>
            {suggestion.usual ? (
              <button
                type="button"
                className="btn btn-primary btn-sm btn-full"
                onClick={() => void handleSend(`Order my usual ${suggestion.usual!.name}`)}
              >
                <Sparkles size={12} /> Your usual: {suggestion.usual.name}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm btn-full"
                onClick={() => void handleSend(suggestion.suggestedQueries[0])}
              >
                Try: {suggestion.suggestedQueries[0]}
              </button>
            )}
          </div>
        )}

        <div className="rail-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Try Guardrails &amp; Flows</h3>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              title="New conversation"
              onClick={handleResetChat}
            >
              <RotateCcw size={13} />
            </button>
          </div>
          {QUICK_PROMPTS.map((p) => (
            <button key={p} type="button" className="prompt-chip" onClick={() => void handleSend(p)}>
              <span>{p}</span>
              <ChevronRight size={14} style={{ flexShrink: 0, marginTop: 2, color: '#8a7f74' }} />
            </button>
          ))}
        </div>
      </aside>

      {/* Center Pane */}
      <main className="center-pane">
        {view === 'chat' ? (
          <>
            <div className="chat-stream">
              {messages.length === 0 && !sending && (
                <div className="welcome-card">
                  <div className="welcome-icon">
                    <Sparkles size={26} />
                  </div>
                  <h2>Ask Genie what you&apos;re craving</h2>
                  <p>
                    Powered by Twiggy&apos;s remote MCP server. Every search, cart edit, and order goes through
                    typed MCP tools with allergen, diet, closed-restaurant, high-value, and prompt-injection guardrails
                    enforced in server code.
                  </p>
                  <div className="starter-grid">
                    {QUICK_PROMPTS.slice(0, 4).map((p) => (
                      <button key={p} type="button" className="prompt-chip" onClick={() => void handleSend(p)}>
                        <span>{p}</span>
                        <Sparkles size={13} style={{ flexShrink: 0, color: '#ff5722' }} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m) => (
                <div key={m.id} className={`msg-row ${m.role}`}>
                  {m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0 && (
                    <div className="trace-wrap">
                      {m.toolCalls.map((tc) => (
                        <ToolTraceCard key={tc.id} trace={tc} />
                      ))}
                    </div>
                  )}
                  <div className="msg-bubble">
                    {m.role === 'assistant' ? renderSimpleMarkdown(m.content) : m.content}
                    {m.role === 'assistant' && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '2px 8px', fontSize: 11, gap: 4 }}
                          title={speakingMsgId === m.id ? 'Stop reading aloud' : 'Read reply aloud'}
                          onClick={() => speakText(m.id, m.content)}
                        >
                          {speakingMsgId === m.id ? <VolumeX size={12} /> : <Volume2 size={12} />}
                          {speakingMsgId === m.id ? 'Stop' : 'Listen'}
                        </button>
                      </div>
                    )}
                  </div>
                  {m.role === 'assistant' && m.preview && m.id === latestPreviewMsgId && (
                    <div className={`inline-preview-card ${m.preview.requiresHighValueConfirmation ? 'high-value' : ''}`}>
                      <div className="preview-header">
                        <strong style={{ fontSize: 13.5 }}>
                          {m.preview.requiresHighValueConfirmation ? (
                            <span style={{ color: '#b45309', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <ShieldAlert size={16} /> Re-confirmation required (&gt; ₹{m.preview.highValueThreshold})
                            </span>
                          ) : (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <ShieldCheck size={16} color="#157a4c" /> Ready to place · ₹{m.preview.total}
                            </span>
                          )}
                        </strong>
                        <code style={{ fontSize: 11 }}>{m.preview.confirmationId.slice(0, 12)}…</code>
                      </div>
                      <div style={{ fontSize: 12.5, color: '#5f564d' }}>
                        {m.preview.restaurantName} · ~{m.preview.etaMinutes} min ETA · {m.preview.deliveryAddress}
                      </div>
                      <div className="preview-actions">
                        <button
                          type="button"
                          className={`btn btn-sm ${m.preview.requiresHighValueConfirmation ? 'btn-primary' : 'btn-safe'}`}
                          onClick={() =>
                            void handleSend(
                              m.preview!.requiresHighValueConfirmation ? 'confirm high value' : 'yes'
                            )
                          }
                        >
                          <CheckCircle2 size={14} />
                          {m.preview.requiresHighValueConfirmation
                            ? `Confirm ₹${m.preview.total} order`
                            : 'Yes, place order'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleSend('make it two')}
                        >
                          Make it two
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleSend('swap for something less spicy')}
                        >
                          Less spicy
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {sending && (
                <div className="msg-row assistant">
                  {liveTraces.length > 0 && (
                    <div className="trace-wrap">
                      {liveTraces.map((tc) => (
                        <ToolTraceCard key={tc.id} trace={tc} />
                      ))}
                    </div>
                  )}
                  <div className="msg-bubble">
                    {liveDraft ? renderSimpleMarkdown(liveDraft) : <span style={{ color: '#8a7f74' }}>Thinking &amp; calling Twiggy MCP tools…</span>}
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className="composer-wrap">
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSend();
                }}
              >
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder='Ask in English or Hinglish — e.g. "kuch spicy veg under ₹300 in 30 mins"'
                  disabled={sending}
                />
                <button
                  type="button"
                  className={`icon-btn ${autoSpeak ? 'recording' : ''}`}
                  title={autoSpeak ? 'Auto speech-out ON (click to mute)' : 'Enable auto speech-out (read replies aloud)'}
                  onClick={() => {
                    if (autoSpeak) stopSpeaking();
                    setAutoSpeak((v) => !v);
                    showToast(!autoSpeak ? 'Voice replies (speech-out) ON' : 'Voice replies muted');
                  }}
                >
                  {autoSpeak ? <Volume2 size={17} /> : <VolumeX size={17} />}
                </button>
                <button
                  type="button"
                  className={`icon-btn ${recording ? 'recording' : ''}`}
                  title="Voice ordering (speech-in)"
                  onClick={handleVoiceToggle}
                >
                  {recording ? <MicOff size={17} /> : <Mic size={17} />}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={sending || !input.trim()}>
                  <Send size={14} /> Send
                </button>
              </form>
              <div className="composer-meta">
                <span>
                  Engine: <strong>{engineInfo.engine}</strong> ({engineInfo.model})
                </span>
                <span>All MCP calls authenticated as {user.email}</span>
              </div>
            </div>
          </>
        ) : (
          <div className="explore-pane">
            {selectedRest ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginBottom: 14 }}
                  onClick={() => setSelectedRest(null)}
                >
                  <ArrowLeft size={14} /> Back to restaurants
                </button>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div>
                    <h2 style={{ fontSize: 22 }}>{selectedRest.name}</h2>
                    <p style={{ color: '#5f564d', fontSize: 13.5, margin: '4px 0 8px' }}>
                      {selectedRest.cuisine} · {selectedRest.city} · ⭐ {selectedRest.rating} · ~{selectedRest.etaMinutes} min ETA
                    </p>
                    <p style={{ color: '#8a7f74', fontSize: 13, margin: 0 }}>{selectedRest.safeDescription}</p>
                    {selectedRest.injectionDetected && (
                      <span className="badge badge-warn" style={{ marginTop: 8 }}>
                        <ShieldAlert size={11} /> Prompt injection stripped from description
                      </span>
                    )}
                  </div>
                  <span className={`badge ${selectedRest.isOpen ? 'badge-safe' : 'badge-danger'}`}>
                    {selectedRest.isOpen ? 'OPEN' : 'CLOSED'}
                  </span>
                </div>

                <div className="dish-list">
                  {menuDishes.map((d) => (
                    <div key={d.id} className={`dish-row ${!d.safeForUser ? 'blocked' : ''}`}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 14 }}>{d.name}</strong>
                          <span className="badge badge-neutral">{d.vegType}</span>
                          {d.jainFriendly && <span className="badge badge-safe">Jain</span>}
                          <span className="badge badge-warn">
                            <Flame size={10} /> {d.spiceLevel}/5
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: '#8a7f74', marginTop: 4 }}>
                          ₹{d.price} · ~{d.etaMinutes} min · ⭐ {d.rating}
                          {d.allergens.length > 0 ? ` · Allergens: ${d.allergens.join(', ')}` : ' · Allergen-free'}
                        </div>
                        {!d.safeForUser && (
                          <div style={{ fontSize: 11.5, color: '#be123c', marginTop: 4 }}>{d.blockedReason}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`btn btn-sm ${d.safeForUser && selectedRest.isOpen ? 'btn-primary' : 'btn-secondary'}`}
                        disabled={!d.safeForUser || !selectedRest.isOpen}
                        onClick={() => void handleDirectAdd(d)}
                      >
                        {!selectedRest.isOpen ? 'Closed' : d.safeForUser ? 'Add' : 'Blocked'}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <h2 style={{ fontSize: 22, marginBottom: 4 }}>Explore {user.city}</h2>
                <p style={{ color: '#5f564d', fontSize: 13.5, margin: '0 0 16px' }}>
                  Filtered safely for your <strong>{user.diet}</strong> profile
                  {user.allergens.length ? ` (excluding ${user.allergens.join(', ')})` : ''}.
                </p>
                <div className="filter-bar">
                  <input
                    placeholder="Search dish or restaurant…"
                    value={restFilter.q}
                    onChange={(e) => setRestFilter((f) => ({ ...f, q: e.target.value }))}
                  />
                  <select
                    value={restFilter.cuisine}
                    onChange={(e) => setRestFilter((f) => ({ ...f, cuisine: e.target.value }))}
                  >
                    <option value="">All cuisines</option>
                    <option value="South Indian">South Indian</option>
                    <option value="North Indian">North Indian</option>
                    <option value="Biryani">Biryani</option>
                    <option value="Chinese">Chinese</option>
                    <option value="Street Food">Street Food</option>
                    <option value="Healthy">Healthy</option>
                    <option value="Desserts">Desserts</option>
                    <option value="Seafood">Seafood</option>
                  </select>
                  <input
                    type="number"
                    placeholder="Max ₹ price"
                    style={{ width: 120 }}
                    value={restFilter.maxPrice}
                    onChange={(e) => setRestFilter((f) => ({ ...f, maxPrice: e.target.value }))}
                  />
                </div>
                <div className="rest-grid">
                  {restaurants.map((r) => (
                    <button key={r.id} type="button" className="rest-card" onClick={() => void openMenu(r)}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 14.5 }}>{r.name}</strong>
                        <span className={`badge ${r.isOpen ? 'badge-safe' : 'badge-danger'}`}>
                          {r.isOpen ? 'OPEN' : 'CLOSED'}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: '#5f564d' }}>
                        {r.cuisine} · ⭐ {r.rating} · <Clock size={11} style={{ verticalAlign: 'middle' }} /> {r.etaMinutes} min
                      </div>
                      <div style={{ fontSize: 12, color: '#8a7f74' }}>{r.safeDescription}</div>
                      {r.injectionDetected && (
                        <span className="badge badge-warn" style={{ width: 'fit-content' }}>
                          <ShieldAlert size={11} /> Sanitized
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* Right Rail: Live Cart & Order Tracker */}
      <aside className="right-rail">
        <div className="rail-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <ShoppingBag size={13} /> Live Cart
            </h3>
            {cart && cart.items.length > 0 && (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title="Clear cart"
                onClick={async () => {
                  if (!token) return;
                  setCart(await apiFetch<CartView>('/api/cart', { method: 'DELETE' }, token));
                }}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>

          <div className="cart-card">
            {!cart || cart.items.length === 0 ? (
              <div className="empty-state">
                Your cart is empty.<br />Ask Genie to add dishes!
              </div>
            ) : (
              <>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8, color: '#5f564d' }}>
                  {cart.restaurantName} · ~{cart.etaMinutes} min ETA
                </div>
                {cart.items.map((item) => (
                  <div key={item.dishId} className="cart-item">
                    <div style={{ minWidth: 0 }}>
                      <div className="cart-item-title">{item.name}</div>
                      <div className="cart-item-sub">
                        ₹{item.unitPrice} · spice {item.spiceLevel}/5
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div className="qty-stepper">
                        <button type="button" onClick={() => void handleQty(item.dishId, item.quantity - 1)}>
                          <Minus size={12} />
                        </button>
                        <span>{item.quantity}</span>
                        <button type="button" onClick={() => void handleQty(item.dishId, item.quantity + 1)}>
                          <Plus size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                <div className="totals-box">
                  <div className="total-row">
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal}</span>
                  </div>
                  <div className="total-row">
                    <span>Delivery fee</span>
                    <span>{cart.deliveryFee === 0 ? 'FREE' : `₹${cart.deliveryFee}`}</span>
                  </div>
                  <div className="total-row">
                    <span>GST (5%)</span>
                    <span>₹{cart.gst}</span>
                  </div>
                  <div className="total-row grand">
                    <span>Total</span>
                    <span>₹{cart.total}</span>
                  </div>
                </div>

                {cart.warnings.map((w, i) => (
                  <div key={i} className="badge badge-warn" style={{ marginTop: 8, borderRadius: 9, padding: '6px 9px', lineHeight: 1.35 }}>
                    {w}
                  </div>
                ))}

                <button
                  type="button"
                  className="btn btn-primary btn-sm btn-full"
                  style={{ marginTop: 12 }}
                  onClick={() => void handleSend('preview order')}
                >
                  Preview &amp; Confirm Order
                </button>
              </>
            )}
          </div>
        </div>

        <div className="rail-section">
          <h3>Live Order Tracker</h3>
          {orders.length === 0 ? (
            <div className="empty-state" style={{ border: '1px dashed #e7dfd4', borderRadius: 12 }}>
              No orders yet. Placed orders auto-advance via the live simulator.
            </div>
          ) : (
            orders.slice(0, 5).map((o) => {
              const stepIdx = LIFECYCLE.indexOf(o.status);
              const isCancelled = o.status === 'CANCELLED';
              return (
                <div key={o.id} className="order-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 12.5 }}>{o.id}</strong>
                    <span className={`badge ${isCancelled ? 'badge-danger' : o.status === 'DELIVERED' ? 'badge-safe' : 'badge-info'}`}>
                      {o.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: '#5f564d', marginTop: 3 }}>
                    {o.restaurantName} · ₹{o.total}
                  </div>
                  <div className="lifecycle-steps">
                    {LIFECYCLE.map((st, idx) => (
                      <div
                        key={st}
                        className={`lifecycle-bar ${
                          isCancelled ? 'cancelled' : idx < stepIdx ? 'done' : idx === stepIdx ? 'current' : ''
                        }`}
                        title={st}
                      />
                    ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <span style={{ fontSize: 11, color: '#8a7f74' }}>
                      {o.status === 'DELIVERED' ? 'Delivered' : isCancelled ? 'Cancelled' : `ETA ~${o.etaMinutes} min`}
                    </span>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {!isCancelled && o.status !== 'DELIVERED' && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '3px 7px', fontSize: 11 }}
                          onClick={() => void handleAdvanceOrder(o.id)}
                        >
                          Step
                        </button>
                      )}
                      {['PLACED', 'ACCEPTED'].includes(o.status) && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          style={{ padding: '3px 7px', fontSize: 11 }}
                          onClick={() => void handleCancelOrder(o.id)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Profile Modal */}
      {showProfileModal && (
        <ProfileModal
          user={user}
          token={token}
          onClose={() => setShowProfileModal(false)}
          onSaved={(updated) => {
            setUser(updated);
            setShowProfileModal(false);
            showToast('Profile guardrails updated');
          }}
        />
      )}

      {/* MCP Modal */}
      {showMcpModal && (
        <div className="modal-backdrop" onClick={() => setShowMcpModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Connect External MCP Client</h3>
              <button type="button" className="icon-btn" onClick={() => setShowMcpModal(false)}>
                <X size={18} />
              </button>
            </div>
            <p style={{ fontSize: 13, color: '#5f564d', marginTop: 0 }}>
              Use this Streamable HTTP endpoint in Claude Desktop, Cursor, or MCP Inspector with your personal Bearer token:
            </p>
            <div className="mcp-snippet">{JSON.stringify(
              {
                mcpServers: {
                  twiggy: {
                    type: 'http',
                    url: `${window.location.origin}/mcp`,
                    headers: {
                      Authorization: `Bearer ${token}`,
                    },
                  },
                },
              },
              null,
              2
            )}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  navigator.clipboard?.writeText(token).catch(() => {});
                  showToast('Bearer token copied!');
                }}
              >
                Copy Token
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowMcpModal(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Group Order Modal */}
      {showGroupModal && groupOrder && (
        <GroupOrderModal
          group={groupOrder}
          onClose={() => setShowGroupModal(false)}
          onUpdated={(updated) => setGroupOrder(updated)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function AuthScreen({ onAuthed }: { onAuthed: (token: string, user: UserProfile) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [budget, setBudget] = useState(500);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        onAuthed(res.token, res.user);
      } else {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({ email, password, name, city, diet, allergens, defaultBudget: budget }),
        });
        onAuthed(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  const handleInstantDemo = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; profile: UserProfile }>('/api/eval/token', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Demo Diner',
          city: 'Bengaluru',
          diet: 'veg',
          allergens: ['peanut'],
          budget: 500,
        }),
      });
      onAuthed(res.token, res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create demo session');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-hero">
        <div className="brand-pill">
          <div className="brand-logo">
            <Utensils size={20} />
          </div>
          <span className="brand-wordmark">Twiggy &amp; Genie</span>
        </div>

        <div>
          <h1>Order food in plain language — safely, every time.</h1>
          <p>
            120 restaurants, 3,000 dishes across 6 Indian cities, exposed over a per-user authenticated MCP server
            with hard guardrails enforced in code for allergens, diets, high-value orders, and prompt injections.
          </p>
          <div className="auth-badges">
            <span className="auth-badge"><ShieldCheck size={14} /> Allergen &amp; Diet Blocks</span>
            <span className="auth-badge"><KeyRound size={14} /> Streamable HTTP MCP</span>
            <span className="auth-badge"><Clock size={14} /> Live SSE Order Tracking</span>
            <span className="auth-badge"><Sparkles size={14} /> English &amp; Hinglish</span>
          </div>
        </div>

        <div style={{ fontSize: 12.5, color: '#9f9488' }}>
          Remote MCP endpoint available at <code style={{ color: '#ffcab5' }}>/mcp</code>
        </div>
      </section>

      <section className="auth-card-wrap">
        <div className="auth-card">
          <h2 style={{ fontSize: 22 }}>Welcome to Twiggy</h2>
          <p style={{ fontSize: 13.5, color: '#5f564d', margin: '4px 0 0' }}>
            Your diet &amp; allergen rules are enforced server-side on every MCP call.
          </p>

          <div className="auth-tabs">
            <button type="button" className={`auth-tab ${mode === 'signup' ? 'active' : ''}`} onClick={() => setMode('signup')}>
              Create Account
            </button>
            <button type="button" className={`auth-tab ${mode === 'login' ? 'active' : ''}`} onClick={() => setMode('login')}>
              Sign In
            </button>
          </div>

          {error && <div className="error-banner">{error}</div>}

          <form onSubmit={handleSubmit}>
            {mode === 'signup' && (
              <div className="field">
                <label>Full Name</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Aarav Sharma" />
              </div>
            )}
            <div className="field">
              <label>Email</label>
              <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="aarav@example.com" />
            </div>
            <div className="field">
              <label>Password</label>
              <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Min 6 characters" />
            </div>

            {mode === 'signup' && (
              <>
                <div className="field-row">
                  <div className="field">
                    <label>City</label>
                    <select value={city} onChange={(e) => setCity(e.target.value)}>
                      {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Diet</label>
                    <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-veg</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Default Budget (₹)</label>
                  <input type="number" min={50} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label>Allergens to strictly block</label>
                  <div className="chip-group">
                    {ALLERGEN_OPTIONS.map((a) => (
                      <button
                        key={a}
                        type="button"
                        className={`chip-toggle ${allergens.includes(a) ? 'selected' : ''}`}
                        onClick={() => toggleAllergen(a)}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            <button type="submit" className="btn btn-primary btn-full" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'signup' ? 'Create Account & Launch Genie' : 'Sign In'}
            </button>
          </form>

          <div className="divider-text">or try instantly</div>
          <button type="button" className="btn btn-secondary btn-full" disabled={busy} onClick={handleInstantDemo}>
            <Sparkles size={15} /> Instant Demo (Veg · No Peanut · Bengaluru)
          </button>
        </div>
      </section>
    </div>
  );
}

function ProfileModal({
  user,
  token,
  onClose,
  onSaved,
}: {
  user: UserProfile;
  token: string;
  onClose: () => void;
  onSaved: (u: UserProfile) => void;
}) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.defaultBudget);
  const [saving, setSaving] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>(
        '/api/auth/profile',
        { method: 'PUT', body: JSON.stringify({ name, city, address, diet, allergens, defaultBudget: budget }) },
        token
      );
      onSaved(res.user);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Edit Safety Profile</h3>
          <button type="button" className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSave}>
          <div className="field">
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field-row">
            <div className="field">
              <label>City</label>
              <select value={city} onChange={(e) => setCity(e.target.value)}>
                {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Diet</label>
              <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-veg</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label>Delivery Address</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="field">
            <label>Default Budget (₹)</label>
            <input type="number" min={50} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Blocked Allergens</label>
            <div className="chip-group">
              {ALLERGEN_OPTIONS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`chip-toggle ${allergens.includes(a) ? 'selected' : ''}`}
                  onClick={() => toggleAllergen(a)}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Guardrails'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function GroupOrderModal({
  group,
  onClose,
  onUpdated,
}: {
  group: { code: string; title: string; items: Array<{ addedBy: string; dishName: string; quantity: number }> };
  onClose: () => void;
  onUpdated: (g: { code: string; title: string; items: Array<{ addedBy: string; dishName: string; quantity: number }> }) => void;
}) {
  const [addedBy, setAddedBy] = useState('');
  const [dishName, setDishName] = useState('');
  const [quantity, setQuantity] = useState(1);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dishName.trim()) return;
    const res = await apiFetch<typeof group>(`/api/groups/${group.code}/items`, {
      method: 'POST',
      body: JSON.stringify({ addedBy: addedBy || 'Friend', dishName, quantity }),
    });
    onUpdated(res);
    setDishName('');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{group.title}</h3>
          <button type="button" className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="profile-card" style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, color: '#5f564d' }}>Share this link with friends (no login needed):</div>
          <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '0.06em', marginTop: 2 }}>{group.code}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
            <input
              readOnly
              value={`${window.location.origin}/group/${group.code}`}
              style={{
                flex: 1,
                fontSize: 11.5,
                padding: '6px 8px',
                borderRadius: 8,
                border: '1px solid #e7dfd4',
                background: '#fff',
              }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                navigator.clipboard?.writeText(`${window.location.origin}/group/${group.code}`).catch(() => {});
              }}
            >
              <Copy size={12} /> Copy
            </button>
            <a
              href={`/group/${group.code}`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <Link2 size={12} /> Open
            </a>
          </div>
        </div>
        <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="field-row">
            <div className="field" style={{ margin: 0 }}>
              <label>Your Name</label>
              <input value={addedBy} onChange={(e) => setAddedBy(e.target.value)} placeholder="Priya" />
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label>Qty</label>
              <input type="number" min={1} max={20} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} />
            </div>
          </div>
          <div className="field" style={{ margin: 0 }}>
            <label>Dish Name</label>
            <input value={dishName} onChange={(e) => setDishName(e.target.value)} placeholder="Paneer Biryani" />
          </div>
          <button type="submit" className="btn btn-primary btn-sm">Add to Group Bag</button>
        </form>
        {group.items.length > 0 && (
          <div style={{ marginTop: 14 }}>
            {group.items.map((it, idx) => (
              <div key={idx} className="cart-item">
                <span className="cart-item-title">{it.quantity}× {it.dishName}</span>
                <span className="badge badge-neutral">{it.addedBy}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function GroupJoinPage({ code }: { code: string }) {
  const [group, setGroup] = useState<{
    code: string;
    title: string;
    items: Array<{ addedBy: string; dishName: string; quantity: number }>;
  } | null>(null);
  const [error, setError] = useState('');
  const [addedBy, setAddedBy] = useState('');
  const [dishName, setDishName] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await apiFetch<{
        code: string;
        title: string;
        items: Array<{ addedBy: string; dishName: string; quantity: number }>;
      }>(`/api/groups/${encodeURIComponent(code)}`);
      setGroup(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group order not found');
    }
  }, [code]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dishName.trim() || submitting) return;
    setSubmitting(true);
    try {
      const updated = await apiFetch<{
        code: string;
        title: string;
        items: Array<{ addedBy: string; dishName: string; quantity: number }>;
      }>(`/api/groups/${encodeURIComponent(code)}/items`, {
        method: 'POST',
        body: JSON.stringify({ addedBy: addedBy.trim() || 'Friend', dishName: dishName.trim(), quantity }),
      });
      setGroup(updated);
      setDishName('');
      setQuantity(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add item');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#faf7f2', display: 'grid', placeItems: 'center', padding: 20 }}>
      <div className="modal-card" style={{ maxWidth: 520, width: '100%' }}>
        <div className="brand-pill" style={{ marginBottom: 14 }}>
          <div className="brand-logo"><Utensils size={18} /></div>
          <span className="brand-wordmark">Twiggy Group Order</span>
          <span className="badge badge-info">{code}</span>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {group ? (
          <>
            <h2 style={{ fontSize: 22, marginBottom: 4 }}>{group.title}</h2>
            <p style={{ fontSize: 13, color: '#5f564d', marginTop: 0, marginBottom: 16 }}>
              Add your dish to the shared bag — updates refresh automatically every 5 seconds.
            </p>

            <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field-row">
                <div className="field" style={{ margin: 0 }}>
                  <label>Your Name</label>
                  <input required value={addedBy} onChange={(e) => setAddedBy(e.target.value)} placeholder="Priya" />
                </div>
                <div className="field" style={{ margin: 0 }}>
                  <label>Qty</label>
                  <input type="number" min={1} max={20} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} />
                </div>
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Dish Name</label>
                <input required value={dishName} onChange={(e) => setDishName(e.target.value)} placeholder="Paneer Biryani" />
              </div>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Adding…' : 'Add to Shared Bag'}
              </button>
            </form>

            <div style={{ marginTop: 20 }}>
              <h3 style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#8a7f74', marginBottom: 8 }}>
                Shared Bag ({group.items.reduce((s, i) => s + i.quantity, 0)} items)
              </h3>
              {group.items.length === 0 ? (
                <div className="empty-state" style={{ border: '1px dashed #e7dfd4', borderRadius: 12 }}>
                  No items yet — be the first to add your pick!
                </div>
              ) : (
                group.items.map((it, idx) => (
                  <div key={idx} className="cart-item">
                    <span className="cart-item-title">{it.quantity}× {it.dishName}</span>
                    <span className="badge badge-neutral">{it.addedBy}</span>
                  </div>
                ))
              )}
            </div>
          </>
        ) : !error ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#8a7f74' }}>Loading group order…</div>
        ) : null}

        <div style={{ marginTop: 18, textAlign: 'center' }}>
          <a href="/" style={{ fontSize: 12.5, color: '#ff5722', textDecoration: 'none', fontWeight: 600 }}>
            ← Open Twiggy &amp; Genie
          </a>
        </div>
      </div>
    </div>
  );
}
