/**
 * Privacy-first UX friction telemetry. The wire schema is deliberately small:
 * no element text, labels, URLs, IDs, request bodies, or user identifiers are
 * ever serialized. Selector and route values are allowlisted before transport.
 */
export const UX_FRICTION_EVENT_TYPES = [
  'rage_click',
  'dead_click',
  'latency_spike',
  'prompt_retry',
] as const;

export type UXFrictionEventType = (typeof UX_FRICTION_EVENT_TYPES)[number];
export type UXViewportBucket = 'mobile' | 'desktop';

export const UX_FRICTION_SELECTORS = [
  'button',
  'link',
  'menuitem',
  'option',
  'row',
  'card',
  'input',
  'select',
  'textarea',
  'form',
  'interactive',
  'page',
  'main-thread',
  'route-transition',
] as const;

export type UXFrictionSelector = (typeof UX_FRICTION_SELECTORS)[number];

export interface UXFrictionEvent {
  type: UXFrictionEventType;
  routePath: string;
  selector: UXFrictionSelector;
  viewport: UXViewportBucket;
  /** Number of repeated interactions represented by this event, when relevant. */
  count: number;
  /** Duration in milliseconds; present only for latency events. */
  latencyMs?: number;
}

export interface UXFrictionBatch {
  events: UXFrictionEvent[];
}

export const UX_FRICTION_ENDPOINT = '/api/telemetry/ux';
export const UX_FRICTION_BATCH_LIMIT = 25;
export const UX_FRICTION_MAX_LATENCY_MS = 120_000;

const STATIC_ROUTES = new Set([
  '/',
  '/memory',
  '/artifacts',
  '/providers',
  '/settings',
  '/other',
]);

const SETTINGS_SECTIONS = new Set([
  'about',
  'appearance',
  'chat',
  'data',
  'personalize',
  'plan',
  'privacy',
  'profile',
  'voice',
]);

const EVENT_TYPE_SET = new Set<string>(UX_FRICTION_EVENT_TYPES);
const SELECTOR_SET = new Set<string>(UX_FRICTION_SELECTORS);

/**
 * Keep only well-known route shapes. In particular, strip queries/fragments
 * and collapse unknown or dynamic routes so IDs and user-provided path text
 * can never enter the telemetry payload.
 */
export function sanitizeUXRoutePath(value: unknown): string {
  if (typeof value !== 'string') return '/other';
  const pathname = value.split(/[?#]/, 1)[0] ?? '';
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (STATIC_ROUTES.has(normalized)) return normalized;

  const settingsMatch = normalized.match(/^\/settings\/([a-z-]{1,32})$/i);
  if (settingsMatch) {
    const section = settingsMatch[1]!.toLowerCase();
    return SETTINGS_SECTIONS.has(section) ? `/settings/${section}` : '/other';
  }
  return '/other';
}

/** Unknown selector values are reduced to a generic, non-identifying token. */
export function sanitizeUXSelector(value: unknown): UXFrictionSelector {
  return typeof value === 'string' && SELECTOR_SET.has(value)
    ? (value as UXFrictionSelector)
    : 'interactive';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedInteger(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return null;
  }
  if (value < 1 || value > max) return null;
  return value;
}

/**
 * Rebuild a single event from the explicit schema. Extra properties (including
 * prompt, email, IP, or arbitrary labels) are discarded, never copied through.
 */
export function normalizeUXFrictionEvent(value: unknown): UXFrictionEvent | null {
  if (!isRecord(value) || typeof value.type !== 'string' || !EVENT_TYPE_SET.has(value.type)) {
    return null;
  }
  if (value.viewport !== 'mobile' && value.viewport !== 'desktop') return null;

  const count = boundedInteger(value.count, 1, 100);
  if (count === null) return null;

  let latencyMs: number | undefined;
  if (value.latencyMs !== undefined) {
    if (
      typeof value.latencyMs !== 'number' ||
      !Number.isFinite(value.latencyMs) ||
      value.latencyMs < 0 ||
      value.latencyMs > UX_FRICTION_MAX_LATENCY_MS
    ) {
      return null;
    }
    latencyMs = Math.round(value.latencyMs);
  }
  if (value.type === 'latency_spike' && latencyMs === undefined) return null;

  return {
    type: value.type as UXFrictionEventType,
    routePath: sanitizeUXRoutePath(value.routePath),
    selector: sanitizeUXSelector(value.selector),
    viewport: value.viewport,
    count,
    ...(latencyMs === undefined ? {} : { latencyMs }),
  };
}

/** Validates the batch envelope, then returns only individually valid events. */
export function normalizeUXFrictionBatch(value: unknown): UXFrictionBatch | null {
  if (!isRecord(value) || !Array.isArray(value.events) || value.events.length > UX_FRICTION_BATCH_LIMIT) {
    return null;
  }
  return {
    events: value.events
      .map((event) => normalizeUXFrictionEvent(event))
      .filter((event): event is UXFrictionEvent => event !== null),
  };
}

interface RageClickState {
  firstAt: number;
  lastAt: number;
  count: number;
  emitted: boolean;
}

interface PendingDeadClick {
  target: HTMLElement;
  timer: number;
  observer: MutationObserver | null;
  changed: boolean;
  routePath: string;
}

export interface UXFrictionCollectorOptions {
  /** Test seam; production sends the same sanitized batch through sendBeacon. */
  onBatch?: (events: readonly UXFrictionEvent[]) => void;
  /** Test seam; defaults to the browser's monotonic performance clock. */
  now?: () => number;
  window?: Window;
  document?: Document;
}

export interface UXFrictionCollector {
  /** Notify the collector after a client-side route transition. */
  routeChanged(pathname: string): void;
  /** Flush the current batch immediately (also used on page hide). */
  flush(): void;
  /** Remove listeners and restore instrumented network methods. */
  stop(): void;
}

const RAGE_CLICK_WINDOW_MS = 750;
const DEAD_CLICK_WINDOW_MS = 500;
const LONG_TASK_THRESHOLD_MS = 150;
const SLOW_ROUTE_THRESHOLD_MS = 500;
const PROMPT_RETRY_WINDOW_MS = 10_000;
const IDLE_FLUSH_TIMEOUT_MS = 1_500;
const MAX_QUEUED_EVENTS = 40;

type IdleWindow = Window & {
  requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
};

function getActionableElement(target: EventTarget | null, doc: Document): HTMLElement | null {
  if (!(target instanceof (doc.defaultView?.Element ?? Element))) return null;
  const actionable = target.closest(
    'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="row"], [data-ux-friction-interactive]',
  );
  if (!(actionable instanceof (doc.defaultView?.HTMLElement ?? HTMLElement))) return null;
  if (!doc.documentElement.contains(actionable)) return null;
  return actionable;
}

function selectorForElement(element: HTMLElement): UXFrictionSelector {
  const explicit = element.getAttribute('data-ux-friction-interactive');
  if (explicit === 'card' || explicit === 'row') return explicit;

  const role = element.getAttribute('role');
  if (role === 'menuitem') return 'menuitem';
  if (role === 'option') return 'option';
  if (role === 'row' || element.tagName === 'TR') return 'row';
  if (role === 'button' || element.tagName === 'BUTTON') return 'button';
  if (role === 'link' || element.tagName === 'A') return 'link';
  if (element.tagName === 'SELECT') return 'select';
  if (element.tagName === 'TEXTAREA') return 'textarea';
  if (element.tagName === 'INPUT') return 'input';
  return 'interactive';
}

function selectorForLongTask(): UXFrictionSelector {
  return 'main-thread';
}

function roundLatency(value: number): number {
  return Math.max(0, Math.min(UX_FRICTION_MAX_LATENCY_MS, Math.round(value)));
}

/**
 * Start an invisible, page-lifetime collector. It only keeps short-lived
 * counters in memory and sends bounded, allowlisted event batches while idle.
 */
export function startUXFrictionTelemetry(
  options: UXFrictionCollectorOptions = {},
): UXFrictionCollector {
  const browserWindow = options.window ?? window;
  const browserDocument = options.document ?? document;
  const idleWindow = browserWindow as IdleWindow;
  const now = options.now ?? (() => browserWindow.performance.now());
  const rageStates = new WeakMap<HTMLElement, RageClickState>();
  const pendingDeadByTarget = new WeakMap<HTMLElement, Set<PendingDeadClick>>();
  const pendingDeadClicks = new Set<PendingDeadClick>();
  const queue: UXFrictionEvent[] = [];
  const assistantStatuses = new WeakMap<Element, string>();

  let active = true;
  let currentRoute = sanitizeUXRoutePath(browserWindow.location.pathname);
  let latestNavigationIntentAt: number | null = null;
  let lastAssistantCompletionAt: number | null = null;
  let idleHandle: number | null = null;
  let fallbackIdleTimer: number | null = null;

  const emit = (event: UXFrictionEvent) => {
    if (!active) return;
    if (queue.length >= MAX_QUEUED_EVENTS) queue.shift();
    queue.push(event);
    scheduleFlush();
  };

  const viewport = (): UXViewportBucket =>
    browserWindow.innerWidth < 768 ? 'mobile' : 'desktop';

  const makeEvent = (
    type: UXFrictionEventType,
    selector: UXFrictionSelector,
    metrics: { count?: number; latencyMs?: number } = {},
    routePath = currentRoute,
  ): UXFrictionEvent => ({
    type,
    routePath: sanitizeUXRoutePath(routePath),
    selector: sanitizeUXSelector(selector),
    viewport: viewport(),
    count: Math.max(1, Math.min(100, Math.round(metrics.count ?? 1))),
    ...(metrics.latencyMs === undefined ? {} : { latencyMs: roundLatency(metrics.latencyMs) }),
  });

  const flush = () => {
    if (idleHandle !== null) {
      idleWindow.cancelIdleCallback?.(idleHandle);
      idleHandle = null;
    }
    if (fallbackIdleTimer !== null) {
      browserWindow.clearTimeout(fallbackIdleTimer);
      fallbackIdleTimer = null;
    }
    if (queue.length === 0) return;

    const events = queue.splice(0, UX_FRICTION_BATCH_LIMIT);
    if (options.onBatch) {
      options.onBatch(events);
      if (queue.length > 0) scheduleFlush();
      return;
    }

    const payload = JSON.stringify({ events });
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const sent = browserWindow.navigator.sendBeacon?.(UX_FRICTION_ENDPOINT, blob) ?? false;
      if (!sent && typeof browserWindow.fetch === 'function') {
        void originalFetch.call(browserWindow, UX_FRICTION_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: true,
            credentials: 'same-origin',
          })
          .catch(() => undefined);
      }
    } catch {
      // Telemetry is best-effort and must never affect the application path.
    }
    if (queue.length > 0) scheduleFlush();
  };

  function scheduleFlush(): void {
    if (!active || idleHandle !== null || fallbackIdleTimer !== null || queue.length === 0) return;
    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleHandle = idleWindow.requestIdleCallback(
        () => {
          idleHandle = null;
          flush();
        },
        { timeout: IDLE_FLUSH_TIMEOUT_MS },
      );
    } else {
      fallbackIdleTimer = browserWindow.setTimeout(() => {
        fallbackIdleTimer = null;
        flush();
      }, 0);
    }
  }

  const cancelPendingDeadClicks = (target: HTMLElement) => {
    const targetPending = pendingDeadByTarget.get(target);
    if (!targetPending) return;
    for (const pending of targetPending) {
      browserWindow.clearTimeout(pending.timer);
      pending.observer?.disconnect();
      pendingDeadClicks.delete(pending);
    }
    targetPending.clear();
  };

  // Only observe the control and its explicitly associated aria-controls region.
  // Unrelated network traffic and mutations cannot imply success. Controls with
  // native interactions (links, inputs, forms) are excluded: success cannot be
  // inferred reliably without inspecting private values or global side effects.
  const scheduleDeadClick = (target: HTMLElement, selector: UXFrictionSelector) => {
    if (target.matches('a, input, textarea, select, summary, [disabled], [aria-disabled="true"], [type="submit"]') || target.closest('form')) return;
    if (pendingDeadClicks.size >= 40) return;
    const pending: PendingDeadClick = { target, timer: 0, observer: null, changed: false, routePath: currentRoute };
    const observer = typeof browserGlobals.MutationObserver === 'function'
      ? new browserGlobals.MutationObserver(() => { pending.changed = true; }) : null;
    if (!observer) return; // no trustworthy observation capability
    pending.observer = observer;
    observer.observe(target, { attributes: true, childList: true, subtree: true, characterData: true });
    const controlled = target.getAttribute('aria-controls');
    if (controlled) {
      for (const id of controlled.split(/\s+/).slice(0, 4)) {
        const region = browserDocument.getElementById(id);
        if (region && region !== browserDocument.body && region !== browserDocument.documentElement) {
          observer.observe(region, { attributes: true, childList: true, subtree: true, characterData: true });
        }
      }
    }
    const targetPending = pendingDeadByTarget.get(target) ?? new Set<PendingDeadClick>();
    targetPending.add(pending);
    pendingDeadByTarget.set(target, targetPending);
    pendingDeadClicks.add(pending);
    const originalPath = browserWindow.location.pathname;
    pending.timer = browserWindow.setTimeout(() => {
      targetPending.delete(pending);
      pendingDeadClicks.delete(pending);
      const changed = pending.changed || observer.takeRecords().length > 0;
      observer.disconnect();
      if (!active || changed || !target.isConnected || originalPath !== browserWindow.location.pathname || pending.routePath !== currentRoute) return;
      emit(makeEvent('dead_click', selector, { count: 1 }, pending.routePath));
    }, DEAD_CLICK_WINDOW_MS);
  };

  const scanAssistantStatuses = () => {
    for (const element of browserDocument.querySelectorAll('article.assistant-turn[data-status]')) {
      const status = element.getAttribute('data-status') ?? '';
      const previous = assistantStatuses.get(element);
      if (previous === 'streaming' && status === 'complete') {
        lastAssistantCompletionAt = now();
      }
      assistantStatuses.set(element, status);
    }
  };

  // Seed existing turns so loading old conversation history is not mistaken
  // for an assistant response completed during this page visit.
  scanAssistantStatuses();

  const browserGlobals = browserWindow as Window & typeof globalThis;
  const mutationObserver =
    typeof browserGlobals.MutationObserver === 'function'
      ? new browserGlobals.MutationObserver(() => {
          scanAssistantStatuses();
        })
      : null;
  mutationObserver?.observe(browserDocument.documentElement, {
    attributes: true,
    childList: true,
    subtree: true,
    attributeFilter: ['data-status'],
  });

  const performanceObservers: PerformanceObserver[] = [];
  const PerformanceObserverConstructor = (
    browserWindow as Window & { PerformanceObserver?: typeof PerformanceObserver }
  ).PerformanceObserver;
  if (typeof PerformanceObserverConstructor === 'function') {
    try {
      const longTaskObserver = new PerformanceObserverConstructor((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > LONG_TASK_THRESHOLD_MS) {
            emit(makeEvent('latency_spike', selectorForLongTask(), { latencyMs: entry.duration }));
          }
        }
      });
      longTaskObserver.observe({ type: 'longtask', buffered: false });
      performanceObservers.push(longTaskObserver);
    } catch {
      // Unsupported entry types are a normal browser capability difference.
    }
  }

  const originalFetch = browserWindow.fetch;

  const onClick = (event: Event) => {
    const eventTarget = event.target;
    const element = getActionableElement(eventTarget, browserDocument);
    if (element) {
      if (element.matches('a[href]')) latestNavigationIntentAt = now();
      const clickedAt = now();
      const previous = rageStates.get(element);
      const state: RageClickState =
        previous && clickedAt - previous.firstAt <= RAGE_CLICK_WINDOW_MS
          ? { ...previous, lastAt: clickedAt, count: previous.count + 1 }
          : { firstAt: clickedAt, lastAt: clickedAt, count: 1, emitted: false };
      rageStates.set(element, state);

      if (state.count >= 3 && !state.emitted && clickedAt - state.firstAt <= RAGE_CLICK_WINDOW_MS) {
        state.emitted = true;
        rageStates.set(element, state);
        cancelPendingDeadClicks(element);
        emit(makeEvent('rage_click', selectorForElement(element), { count: state.count }));
      } else if (!state.emitted) {
        scheduleDeadClick(element, selectorForElement(element));
      }
    }

    if (!(eventTarget instanceof (browserDocument.defaultView?.Element ?? Element))) return;
    const retryControl = eventTarget.closest('[data-ux-action="prompt-retry"]');
    if (
      retryControl &&
      retryControl.tagName !== 'FORM' &&
      lastAssistantCompletionAt !== null &&
      now() - lastAssistantCompletionAt <= PROMPT_RETRY_WINDOW_MS
    ) {
      emit(makeEvent('prompt_retry', 'button'));
    }
  };

  const onSubmit = (event: Event) => {
    if (!(event.target instanceof (browserDocument.defaultView?.Element ?? Element))) return;
    const form = event.target.closest('form[data-ux-action="prompt-retry"]');
    if (
      form &&
      lastAssistantCompletionAt !== null &&
      now() - lastAssistantCompletionAt <= PROMPT_RETRY_WINDOW_MS
    ) {
      emit(makeEvent('prompt_retry', 'form'));
    }
  };

  const onPopState = () => {
    latestNavigationIntentAt = now();
  };
  const onVisibilityChange = () => {
    if (browserDocument.visibilityState === 'hidden') flush();
  };
  const onPageHide = () => flush();

  browserDocument.addEventListener('click', onClick, true);
  browserDocument.addEventListener('submit', onSubmit, true);
  browserDocument.addEventListener('visibilitychange', onVisibilityChange);
  browserWindow.addEventListener('popstate', onPopState);
  browserWindow.addEventListener('pagehide', onPageHide);

  const routeChanged = (pathname: string) => {
    const nextRoute = sanitizeUXRoutePath(pathname);
    if (nextRoute === currentRoute) return;
    const elapsed = latestNavigationIntentAt === null ? null : now() - latestNavigationIntentAt;
    currentRoute = nextRoute;
    latestNavigationIntentAt = null;
    if (elapsed !== null && elapsed > SLOW_ROUTE_THRESHOLD_MS && elapsed <= 30_000) {
      emit(makeEvent('latency_spike', 'route-transition', { latencyMs: elapsed }, nextRoute));
    }
  };

  const stop = () => {
    if (!active) return;
    flush();
    active = false;
    mutationObserver?.disconnect();
    for (const observer of performanceObservers) observer.disconnect();
    for (const pending of pendingDeadClicks) { browserWindow.clearTimeout(pending.timer); pending.observer?.disconnect(); }
    pendingDeadClicks.clear();
    browserDocument.removeEventListener('click', onClick, true);
    browserDocument.removeEventListener('submit', onSubmit, true);
    browserDocument.removeEventListener('visibilitychange', onVisibilityChange);
    browserWindow.removeEventListener('popstate', onPopState);
    browserWindow.removeEventListener('pagehide', onPageHide);

  };

  return { routeChanged, flush, stop };
}
