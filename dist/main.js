"use strict";
(() => {
  // src/clock.ts
  var systemClock = { now: () => Date.now() };

  // src/window.ts
  var clampPercent = (n) => Math.min(100, Math.max(0, n));
  var isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  var finiteNumber = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
  var makeWindow = (key, label, percent, resetsAtMs) => resetsAtMs === void 0 ? { key, label, percent: clampPercent(percent) } : { key, label, percent: clampPercent(percent), resetsAtMs };

  // src/parse/claude.ts
  var WINDOWS = [
    ["five_hour", "session", "Session"],
    ["seven_day", "weekly", "Weekly"],
    ["seven_day_opus", "weekly-opus", "Weekly Opus"],
    ["seven_day_sonnet", "weekly-sonnet", "Weekly Sonnet"]
  ];
  var parseIso = (v) => {
    if (typeof v !== "string") return void 0;
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? void 0 : ms;
  };
  function parseClaude(body) {
    if (!isRecord(body)) return [];
    return WINDOWS.flatMap(([field, key, label]) => {
      const w = body[field];
      if (!isRecord(w)) return [];
      const percent = finiteNumber(w.utilization);
      return percent === void 0 ? [] : [makeWindow(key, label, percent, parseIso(w.resets_at))];
    });
  }

  // src/parse/codex.ts
  var WINDOWS2 = [
    ["primary_window", "session", "Session"],
    ["secondary_window", "weekly", "Weekly"]
  ];
  function parseCodex(body) {
    if (!isRecord(body) || !isRecord(body.rate_limit)) return [];
    const limit = body.rate_limit;
    return WINDOWS2.flatMap(([field, key, label]) => {
      const w = limit[field];
      if (!isRecord(w)) return [];
      const percent = finiteNumber(w.used_percent);
      const resetAt = finiteNumber(w.reset_at);
      return percent === void 0 ? [] : [makeWindow(key, label, percent, resetAt === void 0 ? void 0 : resetAt * 1e3)];
    });
  }

  // src/parse/amount.ts
  var amount = (v) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    return Number.isFinite(n) ? n : void 0;
  };

  // src/parse/deepseek.ts
  var readInfo = (v) => {
    if (!isRecord(v) || typeof v.currency !== "string" || v.currency.trim() === "") return [];
    const total = amount(v.total_balance);
    if (total === void 0) return [];
    const granted = amount(v.granted_balance);
    const toppedUp = amount(v.topped_up_balance);
    return [{ currency: v.currency.trim().toUpperCase(), total, ...granted !== void 0 ? { granted } : {}, ...toppedUp !== void 0 ? { toppedUp } : {} }];
  };
  function parseDeepSeekBalance(body) {
    if (!isRecord(body) || typeof body.is_available !== "boolean" || !Array.isArray(body.balance_infos)) return void 0;
    return { isAvailable: body.is_available, infos: body.balance_infos.flatMap(readInfo) };
  }

  // src/money.ts
  var SYMBOLS = { USD: "$", CNY: "\xA5" };
  var LOW_BELOW = { USD: 5, CNY: 35 };
  var signedMoney = (currency, value) => {
    const sign = value < 0 ? "\u2212" : "";
    const abs = Math.abs(value).toFixed(2);
    return SYMBOLS[currency] !== void 0 ? sign + SYMBOLS[currency] + abs : sign + abs + " " + currency;
  };

  // src/parse/kimi.ts
  function parseKimiBalance(body, currency) {
    if (!isRecord(body) || !isRecord(body.data)) return void 0;
    const available = amount(body.data.available_balance);
    if (available === void 0) return void 0;
    const voucher = amount(body.data.voucher_balance);
    const cash = amount(body.data.cash_balance);
    const detail = [
      ...voucher !== void 0 ? ["voucher " + signedMoney(currency, voucher)] : [],
      ...cash !== void 0 ? ["cash " + signedMoney(currency, cash)] : []
    ].join(" \xB7 ");
    const low = LOW_BELOW[currency];
    const tone = available <= 0 ? "failure" : low !== void 0 && available < low ? "warning" : "neutral";
    return {
      isAvailable: available > 0,
      infos: [],
      view: { headline: signedMoney(currency, available) + " left", ...detail !== "" ? { detail } : {}, tone }
    };
  }

  // src/parse/openrouter.ts
  var usd = (v) => signedMoney("USD", v);
  var viewFor = (f) => {
    if (f.remaining === void 0) {
      const headline = f.monthly !== void 0 ? usd(f.monthly) + " this month" : usd(f.usage ?? 0) + " used";
      return { headline, ...f.usage !== void 0 ? { detail: usd(f.usage) + " all time" } : {}, tone: f.disabled ? "failure" : "neutral" };
    }
    const used = f.usage ?? (f.limit !== void 0 ? f.limit - f.remaining : void 0);
    const cap = f.limit ?? (f.usage !== void 0 ? f.usage + f.remaining : void 0);
    const parts = [...used !== void 0 && cap !== void 0 ? ["used " + usd(used) + " of " + usd(cap)] : [], ...f.reset ? ["resets " + f.reset] : []];
    const tone = f.disabled || f.remaining <= 0 ? "failure" : f.remaining < LOW_BELOW.USD ? "warning" : "neutral";
    return { headline: usd(f.remaining) + " left", ...parts.length > 0 ? { detail: parts.join(" \xB7 ") } : {}, tone };
  };
  function parseOpenRouterBalance(body) {
    if (!isRecord(body)) return void 0;
    const f = isRecord(body.data) ? body.data : body;
    const limit = amount(f.limit);
    const remaining = amount(f.limit_remaining);
    const usage = amount(f.usage);
    const monthly = amount(f.usage_monthly);
    if (remaining === void 0 && usage === void 0 && monthly === void 0) return void 0;
    const reset = typeof f.limit_reset === "string" && f.limit_reset.trim() !== "" ? f.limit_reset.trim() : void 0;
    const view = viewFor({ limit, remaining, usage, monthly, reset, disabled: f.disabled === true });
    return { isAvailable: view.tone !== "failure", infos: [], view };
  }

  // src/providers.ts
  var DEEPSEEK_URL = "https://api.deepseek.com/user/balance";
  var OPENROUTER_URL = "https://openrouter.ai/api/v1/key";
  var KIMI_URL = "https://api.moonshot.ai/v1/users/me/balance";
  var KIMI_CN_URL = "https://api.moonshot.cn/v1/users/me/balance";
  var PROVIDERS = [
    { id: "deepseek", label: "DeepSeek", host: "api.deepseek.com", command: "add-deepseek", addTitle: "Add DeepSeek Key\u2026", url: DEEPSEEK_URL, parse: parseDeepSeekBalance },
    { id: "openrouter", label: "OpenRouter", host: "openrouter.ai", command: "add-openrouter", addTitle: "Add OpenRouter Key\u2026", url: OPENROUTER_URL, parse: parseOpenRouterBalance },
    { id: "kimi", label: "Kimi", host: "api.moonshot.ai", command: "add-kimi", addTitle: "Add Kimi Key\u2026", url: KIMI_URL, parse: (body) => parseKimiBalance(body, "USD") },
    { id: "kimi-cn", label: "Kimi (China)", host: "api.moonshot.cn", command: "add-kimi-cn", addTitle: "Add Kimi (China) Key\u2026", url: KIMI_CN_URL, parse: (body) => parseKimiBalance(body, "CNY") }
  ];

  // src/refresh.ts
  var FRESH_MS = 4 * 6e4;
  var MANUAL_FRESH_MS = 6e4;
  var BYPASS_INTERVAL_MS = 6e4;
  var union = (a, b) => a || b ? [.../* @__PURE__ */ new Set([...a ?? [], ...b ?? []])] : void 0;
  var mergeRefresh = (a, b) => {
    const ids = a.ids && b.ids ? union(a.ids, b.ids) : void 0;
    const bypassBackoff = union(a.bypassBackoff, b.bypassBackoff);
    return {
      ...ids ? { ids } : {},
      ...a.manual || b.manual ? { manual: true } : {},
      ...bypassBackoff ? { bypassBackoff } : {}
    };
  };

  // src/retry.ts
  var SEC = 1e3;
  var MIN = 60 * SEC;
  var MIN_RETRY_MS = MIN;
  var MAX_RETRY_MS = 60 * MIN;
  var DEFAULT_RATE_LIMIT_MS = 5 * MIN;
  var FAILURE_BACKOFF_MS = 5 * MIN;
  var THROTTLE_DEFAULT_MS = MIN;
  var headerValue = (headers, name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  function parseRetryAfter(value, nowMs) {
    const text = value?.trim() ?? "";
    if (/^\d+$/.test(text)) return Number(text) * SEC;
    if (!/[A-Za-z]/.test(text)) return void 0;
    const at = Date.parse(text);
    return Number.isFinite(at) ? Math.max(0, at - nowMs) : void 0;
  }
  var clamp = (ms, min, max) => Math.min(max, Math.max(min, ms));
  var rateLimitDelayMs = (retryAfterMs, streak) => retryAfterMs !== void 0 ? clamp(retryAfterMs, MIN_RETRY_MS, MAX_RETRY_MS) : Math.min(MAX_RETRY_MS, DEFAULT_RATE_LIMIT_MS * 2 ** Math.max(0, streak - 1));
  var isThrottle = (message) => /rate limited/i.test(message);
  var throttleDelayMs = (message) => {
    const seconds = /retry in (\d+)\s*s/i.exec(message)?.[1];
    return seconds === void 0 ? THROTTLE_DEFAULT_MS : Math.min(MAX_RETRY_MS, Number(seconds) * SEC);
  };

  // src/state.ts
  var RATE_LIMITED = "Rate limited";
  var OFFLINE = "Machine offline";
  var NO_DATA = "No usage data";
  var NO_BALANCE = "No balance data";
  var KEY_REJECTED = "Key rejected \xB7 remove and add it again";
  var initialState = () => ({ status: "loading", windows: [] });
  var hasData = (state) => state.windows.length > 0 || state.balance !== void 0;
  var degrade = (state, message, extra = {}) => hasData(state) ? { ...state, ...extra, status: "stale", message } : { windows: [], ...extra, status: "error", message };
  function reduce(state, outcome, nowMs) {
    const { nextAttemptAtMs: _wait, rateLimitStreak, ...settled } = state;
    const failure = { nextAttemptAtMs: nowMs + FAILURE_BACKOFF_MS };
    switch (outcome.kind) {
      case "ok":
        return outcome.windows.length === 0 ? { status: "error", windows: [], message: NO_DATA, ...failure } : { status: "ok", windows: outcome.windows, updatedAtMs: nowMs };
      case "balance":
        return outcome.balance.infos.length === 0 && outcome.balance.view === void 0 && outcome.balance.isAvailable ? { status: "error", windows: [], message: NO_BALANCE, ...failure } : { status: "ok", windows: [], balance: outcome.balance, updatedAtMs: nowMs };
      case "unauthorized":
        return { status: "expired", windows: [], ...failure };
      case "needsAuthorization":
        return { status: "needsAuthorization", windows: [] };
      case "rateLimited": {
        const streak = (rateLimitStreak ?? 0) + 1;
        const wait = rateLimitDelayMs(outcome.retryAfterMs, streak);
        return degrade(settled, RATE_LIMITED, { nextAttemptAtMs: nowMs + wait, rateLimitStreak: streak });
      }
      case "throttled":
        return degrade(settled, RATE_LIMITED, { nextAttemptAtMs: nowMs + outcome.retryAfterMs });
      case "offline":
        return degrade(settled, OFFLINE, failure);
      case "failed":
        return degrade(settled, outcome.message, failure);
    }
  }
  var isDue = (state, nowMs) => state.nextAttemptAtMs === void 0 || nowMs >= state.nextAttemptAtMs;
  var isFresh = (state, nowMs, maxAgeMs) => state.updatedAtMs !== void 0 && nowMs - state.updatedAtMs < maxAgeMs;

  // src/store.ts
  var STATE_KEY = "state";
  var MAX_STATE_CHARS = 15e3;
  var MAX_LABEL_CHARS = 60;
  var MAX_MESSAGE_CHARS = 80;
  var STORED_STATUSES = /* @__PURE__ */ new Set(["stale", "error", "expired"]);
  var emptyPersisted = () => ({ order: [], labels: {}, snapshots: {}, nextAttempts: {}, outcomes: {} });
  var WINDOW_KEYS = /* @__PURE__ */ new Set(["session", "weekly", "weekly-opus", "weekly-sonnet"]);
  var readWindow = (v) => {
    if (!isRecord(v) || typeof v.key !== "string" || !WINDOW_KEYS.has(v.key) || typeof v.label !== "string") return [];
    const percent = finiteNumber(v.percent);
    if (percent === void 0) return [];
    const resetsAtMs = finiteNumber(v.resetsAtMs);
    const base = { key: v.key, label: v.label, percent };
    return [resetsAtMs === void 0 ? base : { ...base, resetsAtMs }];
  };
  var MAX_BALANCES = 8;
  var TONES = /* @__PURE__ */ new Set(["neutral", "warning", "failure"]);
  var readView = (v) => {
    if (!isRecord(v) || typeof v.headline !== "string" || !TONES.has(v.tone)) return void 0;
    if (v.detail !== void 0 && typeof v.detail !== "string") return void 0;
    return { headline: v.headline.slice(0, MAX_MESSAGE_CHARS), ...typeof v.detail === "string" ? { detail: v.detail.slice(0, MAX_MESSAGE_CHARS) } : {}, tone: v.tone };
  };
  var readBalance = (v) => {
    if (!isRecord(v) || typeof v.isAvailable !== "boolean" || !Array.isArray(v.infos)) return [];
    const infos = v.infos.slice(0, MAX_BALANCES).flatMap((i) => {
      if (!isRecord(i) || typeof i.currency !== "string" || i.currency === "" || i.currency.length > 8) return [];
      const total = finiteNumber(i.total);
      if (total === void 0) return [];
      const granted = finiteNumber(i.granted);
      const toppedUp = finiteNumber(i.toppedUp);
      return [{ currency: i.currency, total, ...granted !== void 0 ? { granted } : {}, ...toppedUp !== void 0 ? { toppedUp } : {} }];
    });
    if (v.view === void 0) return [{ isAvailable: v.isAvailable, infos }];
    const view = readView(v.view);
    return view ? [{ isAvailable: v.isAvailable, infos, view }] : [];
  };
  var readOutcome = (v) => {
    if (!isRecord(v) || typeof v.status !== "string" || !STORED_STATUSES.has(v.status)) return [];
    const status = v.status;
    return [typeof v.message === "string" ? { status, message: v.message.slice(0, MAX_MESSAGE_CHARS) } : { status }];
  };
  var readSnapshot = (v) => {
    if (!isRecord(v) || !Array.isArray(v.windows)) return [];
    const updatedAtMs = finiteNumber(v.updatedAtMs);
    if (updatedAtMs === void 0) return [];
    const balance = readBalance(v.balance)[0];
    return [{ windows: v.windows.flatMap(readWindow), ...balance ? { balance } : {}, updatedAtMs }];
  };
  function sanitize(raw) {
    if (!isRecord(raw)) return emptyPersisted();
    const order = Array.isArray(raw.order) ? raw.order.filter((id) => typeof id === "string") : [];
    const labels = isRecord(raw.labels) ? Object.fromEntries(
      Object.entries(raw.labels).filter((e) => typeof e[1] === "string").map(([id, label]) => [id, label.slice(0, MAX_LABEL_CHARS)])
    ) : {};
    const snapshots = isRecord(raw.snapshots) ? Object.fromEntries(Object.entries(raw.snapshots).flatMap(([id, s]) => readSnapshot(s).map((snap) => [id, snap]))) : {};
    const nextAttempts = isRecord(raw.nextAttempts) ? Object.fromEntries(Object.entries(raw.nextAttempts).flatMap(([id, at]) => finiteNumber(at) === void 0 ? [] : [[id, Number(at)]])) : {};
    const outcomes = isRecord(raw.outcomes) ? Object.fromEntries(Object.entries(raw.outcomes).flatMap(([id, o]) => readOutcome(o).map((out) => [id, out]))) : {};
    return { order, labels, snapshots, nextAttempts, outcomes };
  }
  async function loadPersisted(leo2) {
    const raw = await leo2.secrets.get(STATE_KEY);
    if (raw === null) return emptyPersisted();
    try {
      return sanitize(JSON.parse(raw));
    } catch {
      return emptyPersisted();
    }
  }
  function fit(state) {
    const byAge = Object.entries(state.snapshots).sort((a, b) => a[1].updatedAtMs - b[1].updatedAtMs);
    const trimmed = (dropped, outcomes) => ({
      ...state,
      outcomes,
      snapshots: Object.fromEntries(byAge.slice(dropped))
    });
    const fits = (candidate) => JSON.stringify(candidate).length <= MAX_STATE_CHARS;
    for (let dropped = 0; dropped <= byAge.length; dropped += 1) {
      const candidate = trimmed(dropped, state.outcomes);
      if (fits(candidate)) return candidate;
    }
    const bare = trimmed(byAge.length, {});
    const kept = Object.entries(state.outcomes);
    for (let count = kept.length - 1; count > 0; count -= 1) {
      const candidate = { ...bare, outcomes: Object.fromEntries(kept.slice(0, count)) };
      if (fits(candidate)) return candidate;
    }
    return bare;
  }
  async function savePersisted(leo2, state) {
    await leo2.secrets.set(STATE_KEY, JSON.stringify(fit(sanitize(state))));
  }

  // src/poller.ts
  var CLAUDE_URL = "https://api.anthropic.com/api/oauth/usage";
  var CODEX_URL = "https://chatgpt.com/backend-api/wham/usage";
  var POLL_INTERVAL_SEC = 300;
  var UNSUPPORTED = "Unsupported account";
  var balanceProvider = (p) => ({
    url: p.url,
    read: (body) => {
      const balance = p.parse(body);
      if (balance === void 0) throw new Error("not a balance response");
      return { kind: "balance", balance };
    }
  });
  var PROVIDERS2 = {
    "claude-code": { url: CLAUDE_URL, read: (body) => ({ kind: "ok", windows: parseClaude(body) }) },
    codex: { url: CODEX_URL, read: (body) => ({ kind: "ok", windows: parseCodex(body) }) },
    ...Object.fromEntries(PROVIDERS.map((p) => ["api-key:" + p.id, balanceProvider(p)]))
  };
  var providerKey = (handle) => handle.kind === "api-key" ? "api-key:" + handle.provider : handle.kind;
  var defaultLabel = (handle) => handle.kind === "api-key" ? handle.name : handle.label.startsWith(".") ? handle.label.slice(1) : handle.label;
  var errorMessage = (e) => e instanceof Error ? e.message : String(e);
  async function fetchOutcome(leo2, handle, nowMs) {
    const provider = PROVIDERS2[providerKey(handle)];
    if (provider === void 0) return { kind: "failed", message: UNSUPPORTED };
    try {
      const res = await leo2.fetch(provider.url, { credential: handle.id, headers: { Accept: "application/json" } });
      if (res.status === 401) return { kind: "unauthorized" };
      if (res.status === 429) return { kind: "rateLimited", retryAfterMs: parseRetryAfter(headerValue(res.headers, "retry-after"), nowMs) };
      if (res.status !== 200) return { kind: "failed", message: "HTTP " + res.status };
      try {
        return provider.read(JSON.parse(res.body));
      } catch {
        return { kind: "failed", message: "Unreadable response" };
      }
    } catch (e) {
      const message = errorMessage(e);
      if (message.includes("credentialNeedsAuthorization")) return { kind: "needsAuthorization" };
      if (message.includes("credentialMachineUnavailable")) return { kind: "offline" };
      return isThrottle(message) ? { kind: "throttled", retryAfterMs: throttleDelayMs(message) } : { kind: "failed", message };
    }
  }
  var storedOutcome = (state) => state.status === "stale" || state.status === "error" || state.status === "expired" ? [state.message === void 0 ? { status: state.status } : { status: state.status, message: state.message }] : [];
  var restoreOutcome = (state, outcome) => {
    if (!outcome) return state;
    const message = outcome.message === void 0 ? {} : { message: outcome.message };
    if (outcome.status === "expired") return { status: "expired", windows: [], nextAttemptAtMs: state.nextAttemptAtMs };
    return hasData(state) ? { ...state, ...message, status: "stale" } : { ...state, ...message, status: "error" };
  };
  function createPoller(leo2, clock, onChange) {
    let entries = [];
    let persisted = null;
    let inFlight = null;
    const lastBypassAt = /* @__PURE__ */ new Map();
    const backedOff = () => entries.filter((e) => e.state.nextAttemptAtMs !== void 0 && e.state.nextAttemptAtMs > clock.now());
    const persist = async () => {
      const base = persisted ?? await loadPersisted(leo2);
      persisted = {
        order: entries.map((e) => e.handle.id),
        labels: Object.fromEntries(Object.entries(base.labels).filter(([id]) => entries.some((e) => e.handle.id === id))),
        snapshots: Object.fromEntries(
          entries.flatMap(
            (e) => hasData(e.state) && e.state.updatedAtMs !== void 0 ? [
              [
                e.handle.id,
                { windows: [...e.state.windows], ...e.state.balance ? { balance: e.state.balance } : {}, updatedAtMs: e.state.updatedAtMs }
              ]
            ] : []
          )
        ),
        nextAttempts: Object.fromEntries(backedOff().map((e) => [e.handle.id, e.state.nextAttemptAtMs ?? 0])),
        outcomes: Object.fromEntries(backedOff().flatMap((e) => storedOutcome(e.state).map((o) => [e.handle.id, o])))
      };
      await savePersisted(leo2, persisted);
    };
    const setState = (id, state) => {
      entries = entries.map((e) => e.handle.id === id ? { ...e, state } : e);
      onChange();
    };
    const restore = (handle, saved) => {
      const snap = saved.snapshots[handle.id];
      const saidAt = saved.nextAttempts[handle.id];
      const base = snap ? { status: "ok", windows: snap.windows, ...snap.balance ? { balance: snap.balance } : {}, updatedAtMs: snap.updatedAtMs } : initialState();
      if (saidAt === void 0 || saidAt <= clock.now()) return base;
      const nextAttemptAtMs = Math.min(saidAt, clock.now() + MAX_RETRY_MS);
      return restoreOutcome({ ...base, nextAttemptAtMs }, saved.outcomes[handle.id]);
    };
    const sync = async () => {
      persisted = persisted ?? await loadPersisted(leo2);
      const saved = persisted;
      const handles = await leo2.credentials.list();
      const rank = (h) => {
        const i = saved.order.indexOf(h.id);
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      };
      const ordered = handles.map((h, i) => ({ h, i })).sort((a, b) => rank(a.h) - rank(b.h) || a.i - b.i).map((x) => x.h);
      entries = ordered.map((handle) => ({
        handle,
        state: entries.find((e) => e.handle.id === handle.id)?.state ?? restore(handle, saved)
      }));
      if (JSON.stringify(entries.map((e) => e.handle.id)) !== JSON.stringify(saved.order)) await persist();
      onChange();
    };
    const claimBypass = (id, options) => {
      if (!options.bypassBackoff?.includes(id)) return false;
      const last = lastBypassAt.get(id);
      if (last !== void 0 && clock.now() - last < BYPASS_INTERVAL_MS) return false;
      lastBypassAt.set(id, clock.now());
      return true;
    };
    const shouldFetch = (state, id, options) => claimBypass(id, options) || isDue(state, clock.now()) && !isFresh(state, clock.now(), options.manual ? MANUAL_FRESH_MS : FRESH_MS);
    const pass = async (options) => {
      for (const { handle } of [...entries]) {
        const current = entries.find((e) => e.handle.id === handle.id);
        if (!current || options.ids && !options.ids.includes(handle.id) || !shouldFetch(current.state, handle.id, options)) continue;
        const outcome = await fetchOutcome(leo2, handle, clock.now());
        if (entries.some((e) => e.handle.id === handle.id)) {
          setState(handle.id, reduce(entries.find((e) => e.handle.id === handle.id)?.state ?? initialState(), outcome, clock.now()));
        }
      }
      await persist();
    };
    let queued = null;
    const run = async (first) => {
      await pass(first);
      while (queued !== null) {
        const next = queued;
        queued = null;
        await pass(next);
      }
    };
    const refresh = (options = {}) => {
      if (inFlight) {
        queued = queued === null ? options : mergeRefresh(queued, options);
        return inFlight;
      }
      inFlight = run(options).finally(() => {
        inFlight = null;
      });
      return inFlight;
    };
    let timer = null;
    const init = async () => {
      timer ?? (timer = leo2.timer(POLL_INTERVAL_SEC, async () => {
        try {
          await sync();
          await refresh();
        } catch (e) {
          leo2.log("error", "poll failed: " + errorMessage(e));
        }
      }));
      await sync();
    };
    return {
      sync,
      refresh,
      init,
      start: async () => {
        await init();
        await refresh();
      },
      accounts: () => entries.map((e) => ({ handle: e.handle, label: persisted?.labels[e.handle.id] ?? defaultLabel(e.handle), state: e.state })),
      rename: async (id, label) => {
        const base = persisted ?? await loadPersisted(leo2);
        const trimmed = label.trim();
        const { [id]: _dropped, ...rest } = base.labels;
        persisted = { ...base, labels: trimmed === "" ? rest : { ...rest, [id]: trimmed } };
        await savePersisted(leo2, persisted);
        onChange();
      }
    };
  }

  // src/balance.ts
  var OUT_OF_CREDIT = "Out of credit";
  var SEPARATOR = " \xB7 ";
  var money = (currency, value) => SYMBOLS[currency] !== void 0 ? SYMBOLS[currency] + value.toFixed(2) : value.toFixed(2) + " " + currency;
  var left = (info) => money(info.currency, info.total) + " left";
  var formatBalance = (balance) => balance.view ? balance.view.headline : balance.infos.length === 0 && !balance.isAvailable ? OUT_OF_CREDIT : balance.infos.map(left).join(SEPARATOR);
  var breakdown = (info) => [
    ...info.granted !== void 0 ? ["granted " + money(info.currency, info.granted)] : [],
    ...info.toppedUp !== void 0 ? ["topped up " + money(info.currency, info.toppedUp)] : []
  ].join(SEPARATOR);
  var breakdownText = (balance) => {
    if (balance.view) return balance.view.detail ?? "";
    const parts = balance.infos.flatMap((info) => breakdown(info) === "" ? [] : [{ currency: info.currency, text: breakdown(info) }]);
    return parts.length > 1 ? parts.map((p) => p.currency + ": " + p.text).join(" | ") : parts[0]?.text ?? "";
  };
  var toneForBalance = (balance) => {
    if (balance.view) return balance.view.tone;
    if (!balance.isAvailable) return "failure";
    return balance.infos.some((i) => LOW_BELOW[i.currency] !== void 0 && i.total < LOW_BELOW[i.currency]) ? "warning" : "neutral";
  };

  // src/format.ts
  var MIN2 = 6e4;
  var HOUR = 60 * MIN2;
  var DAY = 24 * HOUR;
  var percentText = (percent) => Math.round(percent) + "%";
  var pair = (big, unit, rest, restUnit) => rest === 0 ? big + unit : big + unit + " " + rest + restUnit;
  var span = (ms) => {
    if (ms < MIN2) return "<1m";
    if (ms < HOUR) return Math.floor(ms / MIN2) + "m";
    if (ms < DAY) return pair(Math.floor(ms / HOUR), "h", Math.floor(ms % HOUR / MIN2), "m");
    return pair(Math.floor(ms / DAY), "d", Math.floor(ms % DAY / HOUR), "h");
  };
  var resetsIn = (resetsAtMs, nowMs) => resetsAtMs <= nowMs ? "Resetting now" : "Resets in " + span(resetsAtMs - nowMs);
  var resetsCompact = (resetsAtMs, nowMs) => resetsAtMs <= nowMs ? "now" : span(resetsAtMs - nowMs);
  var agoShort = (updatedAtMs, nowMs) => {
    const age = Math.max(0, nowMs - updatedAtMs);
    if (age < MIN2) return "now";
    if (age < HOUR) return Math.floor(age / MIN2) + "m ago";
    if (age < DAY) return Math.floor(age / HOUR) + "h ago";
    return Math.floor(age / DAY) + "d ago";
  };
  var updatedAgo = (updatedAtMs, nowMs) => {
    const age = Math.max(0, nowMs - updatedAtMs);
    if (age < MIN2) return "Updated just now";
    if (age < HOUR) return "Updated " + Math.floor(age / MIN2) + "m ago";
    if (age < DAY) return "Updated " + Math.floor(age / HOUR) + "h ago";
    return "Updated " + Math.floor(age / DAY) + "d ago";
  };
  var MAX_HELP_CHARS = 80;
  var MAX_LINE_CHARS = 120;
  var clip = (text, max) => text.length <= max ? text : text.slice(0, max - 1) + "\u2026";
  var clockTime = (ms) => {
    const d = new Date(ms);
    const h = d.getHours();
    const m = d.getMinutes();
    return (h % 12 === 0 ? 12 : h % 12) + ":" + (m < 10 ? "0" : "") + m + (h < 12 ? " AM" : " PM");
  };

  // src/tone.ts
  var WARNING_AT = 75;
  var FAILURE_AT = 90;
  var toneFor = (percent) => percent >= FAILURE_AT ? "failure" : percent >= WARNING_AT ? "warning" : "neutral";
  var RANK = { neutral: 0, success: 1, warning: 2, failure: 3 };
  var worstTone = (tones) => tones.reduce((worst, t) => worst === void 0 || RANK[t] > RANK[worst] ? t : worst, void 0);
  var highestWindow = (windows) => windows.reduce((best, w) => best === void 0 || w.percent > best.percent ? w : best, void 0);

  // src/views.ts
  var CALLBACKS = {
    refresh: "refresh",
    add: "add",
    authorize: "authorize",
    remove: "remove",
    rename: "rename"
  };
  var KIND_SYMBOL = { "claude-code": "sparkle", codex: "terminal", "api-key": "network" };
  var KIND_NAME = { "claude-code": "Claude Code", codex: "Codex", "api-key": "API key" };
  var pathOf = (handle) => handle.kind === "api-key" ? "" : handle.path;
  var machineOf = (handle) => handle.kind === "api-key" ? void 0 : handle.machine;
  var HEADER_SYMBOL = "speedometer";
  var callback = (id, title, sfSymbol, payload) => ({
    type: "callback",
    id,
    title,
    sfSymbol,
    ...payload ? { payload } : {}
  });
  var addActions = [
    callback(CALLBACKS.add, "Add Claude Account\u2026", "plus.circle", { kind: "claude-code" }),
    callback(CALLBACKS.add, "Add Codex Account\u2026", "plus.circle", { kind: "codex" }),
    ...PROVIDERS.map((p) => callback(CALLBACKS.add, p.addTitle, "key", { kind: "api-key", provider: p.id }))
  ];
  var removeAction = (account) => callback(CALLBACKS.remove, "Remove Account", "minus.circle", { id: account.handle.id });
  var refreshAction = (account) => callback(CALLBACKS.refresh, "Refresh", "arrow.clockwise", { id: account.handle.id });
  var accessory = (sfSymbol, text, color) => ({ type: "Accessory", sfSymbol, text, color });
  var emptyState = () => ({
    type: "EmptyState",
    title: "No accounts yet",
    message: "Add a Claude Code or Codex account to see its rate-limit usage, or an API key (DeepSeek, OpenRouter, Kimi) to see its balance.",
    sfSymbol: "plus.circle",
    actions: addActions
  });
  var meter = (w, nowMs, detail) => ({
    type: "Meter",
    label: w.label,
    value: w.percent / 100,
    valueText: percentText(w.percent),
    ...detail !== void 0 ? { detail } : w.resetsAtMs !== void 0 ? { detail: resetsIn(w.resetsAtMs, nowMs) } : {},
    tone: toneFor(w.percent)
  });
  var MISSING = "\u2014";
  var compactMeter = (w, label, nowMs, isStale) => w === void 0 ? { type: "Meter", label, value: 0, valueText: MISSING, tone: "neutral" } : {
    type: "Meter",
    label,
    value: w.percent / 100,
    valueText: percentText(w.percent),
    ...w.resetsAtMs !== void 0 ? { detail: isStale && w.resetsAtMs <= nowMs ? "reset" : resetsCompact(w.resetsAtMs, nowMs) } : {},
    tone: toneFor(w.percent)
  };
  var SIDEBAR_WINDOWS = [
    ["session", "5h"],
    ["weekly", "7d"]
  ];
  var sidebarMeters = (windows, nowMs, isStale) => windows.length === 0 ? [] : SIDEBAR_WINDOWS.map(([key, label]) => compactMeter(windows.find((w) => w.key === key), label, nowMs, isStale));
  var missingMeter = (label) => ({
    type: "Meter",
    label,
    value: 0,
    valueText: MISSING,
    detail: MISSING,
    tone: "neutral"
  });
  var REQUIRED = [
    ["session", "Session"],
    ["weekly", "Weekly"]
  ];
  var requiredMeters = (windows, nowMs, detail) => windows.length === 0 ? [] : REQUIRED.map(([key, label]) => {
    const w = windows.find((x) => x.key === key);
    return w ? meter(w, nowMs, detail) : missingMeter(label);
  });
  var fullMeters = (windows, nowMs, detail) => {
    const extras = windows.filter((w) => !REQUIRED.some(([key]) => key === w.key)).map((w) => meter(w, nowMs, detail));
    return [...requiredMeters(windows, nowMs, detail), ...extras];
  };
  var stateAccessory = (state) => {
    switch (state.status) {
      case "stale":
        return { ...accessory("arrow.clockwise", "Stale", "warning"), ...state.message !== void 0 ? { help: clip(state.message, MAX_HELP_CHARS) } : {} };
      case "expired":
        return accessory("xmark.circle", "Expired", "failure");
      case "needsAuthorization":
        return accessory("lock.fill", "Locked", "warning");
      case "error":
        return accessory("exclamationmark.triangle", "Error", "warning");
      default:
        return void 0;
    }
  };
  var retryDetail = (state) => state.message === RATE_LIMITED && state.nextAttemptAtMs !== void 0 ? RATE_LIMITED + " \xB7 retrying at " + clockTime(state.nextAttemptAtMs) : void 0;
  var isOffline = (state) => state.message === OFFLINE;
  var machineName = (handle) => machineOf(handle) ?? "This machine";
  var expiredText = ({ handle }) => "Token expired \u2014 use this account in " + KIND_NAME[handle.kind] + (machineOf(handle) !== void 0 ? " (on " + machineOf(handle) + ")" : "") + " to renew";
  var stateText = (account) => {
    const { handle, state } = account;
    switch (state.status) {
      case "loading":
        return "Loading\u2026";
      case "expired":
        return handle.kind === "api-key" ? KEY_REJECTED : expiredText(account);
      case "needsAuthorization":
        if (handle.kind === "api-key") return "Leo needs Keychain access to use this key";
        return handle.kind === "claude-code" ? "Leo needs Keychain access to read this account" : "Leo needs access to read this account";
      case "error":
        return retryDetail(state) ?? (isOffline(state) ? machineName(handle) + " is offline" : clip(state.message ?? NO_DATA, MAX_LINE_CHARS));
      default:
        return void 0;
    }
  };
  var signInCommand = (account) => {
    const { kind } = account.handle;
    const path = pathOf(account.handle);
    return kind === "claude-code" ? "CLAUDE_CONFIG_DIR=" + path + " claude" : "CODEX_HOME=" + path + " codex login";
  };
  var leadingActions = (account) => {
    switch (account.state.status) {
      case "expired":
        if (account.handle.kind === "api-key") return [];
        return [{ type: "copy", title: "Copy Sign-in Command", sfSymbol: "doc", text: signInCommand(account) }];
      case "needsAuthorization":
        return [callback(CALLBACKS.authorize, "Grant Access\u2026", "key", { id: account.handle.id })];
      default:
        return [];
    }
  };
  var staleDetail = ({ handle, state }) => {
    if (state.status !== "stale") return void 0;
    if (retryDetail(state) !== void 0) return retryDetail(state);
    if (state.updatedAtMs === void 0) return void 0;
    const lead = isOffline(state) ? machineName(handle) + " is offline" : "Couldn't refresh";
    return clip(lead + " \xB7 values from " + clockTime(state.updatedAtMs), MAX_LINE_CHARS);
  };
  var renameForm = (account) => ({
    type: "Form",
    id: CALLBACKS.rename,
    title: "Rename Account",
    fields: [
      { id: "label", type: "text", label: "Name", value: account.label },
      {
        id: "submit",
        type: "submit",
        label: "Rename",
        action: { type: "callback", id: CALLBACKS.rename, payload: { id: account.handle.id } }
      }
    ]
  });
  var group = (account, children, subtitle, actions, acc = stateAccessory(account.state), layout = void 0) => {
    return {
      type: "Group",
      title: account.label,
      ...subtitle !== void 0 ? { subtitle } : {},
      sfSymbol: KIND_SYMBOL[account.handle.kind],
      ...layout !== void 0 ? { meterLayout: layout } : {},
      ...acc ? { accessory: acc } : {},
      children,
      actions
    };
  };
  var sidebarAccessory = (account, nowMs) => {
    const { state } = account;
    if (state.status !== "stale") return stateAccessory(state);
    const help = staleDetail(account);
    return {
      ...accessory("clock", state.updatedAtMs !== void 0 ? agoShort(state.updatedAtMs, nowMs) : "Stale", "neutral"),
      ...help !== void 0 ? { help: clip(help, MAX_HELP_CHARS) } : {}
    };
  };
  var balanceAccessory = ({ state }) => {
    if (state.balance === void 0) return void 0;
    switch (toneForBalance(state.balance)) {
      case "failure":
        return accessory("xmark.circle", OUT_OF_CREDIT, "failure");
      case "warning":
        return accessory("exclamationmark.triangle", "Low", "warning");
      default:
        return void 0;
    }
  };
  var balanceSidebarAccessory = (account, nowMs) => {
    const tone = balanceAccessory(account);
    if (account.state.status === "ok") return tone;
    if (tone === void 0) return sidebarAccessory(account, nowMs);
    const help = staleDetail(account);
    return help === void 0 ? tone : { ...tone, help: clip(help, MAX_HELP_CHARS) };
  };
  var balanceSidebarGroup = (account, nowMs) => {
    const { state } = account;
    const line = state.balance !== void 0 && hasData(state) ? formatBalance(state.balance) : stateText(account);
    const accessory2 = balanceSidebarAccessory(account, nowMs);
    const age = state.status === "stale" && state.updatedAtMs !== void 0 && accessory2?.sfSymbol !== "clock" ? agoShort(state.updatedAtMs, nowMs) : void 0;
    const subtitle = clip([line ?? KIND_NAME[account.handle.kind], age].filter((p) => p !== void 0).join(" \xB7 "), MAX_LINE_CHARS);
    const actions = [...leadingActions(account), refreshAction(account), ...addActions, removeAction(account)];
    return group(account, [], subtitle, actions, accessory2, "inline");
  };
  var sidebarGroup = (account, nowMs) => {
    if (account.handle.kind === "api-key") return balanceSidebarGroup(account, nowMs);
    const children = sidebarMeters(account.state.windows, nowMs, account.state.status === "stale");
    const text = children.length === 0 ? stateText(account) : void 0;
    const subtitle = clip(text ?? KIND_NAME[account.handle.kind], MAX_LINE_CHARS);
    const actions = [...leadingActions(account), refreshAction(account), ...addActions, removeAction(account)];
    return group(account, children, subtitle, actions, sidebarAccessory(account, nowMs), "inline");
  };
  var balanceFullGroup = (account, nowMs) => {
    const { state } = account;
    const total = state.balance !== void 0 && hasData(state) ? formatBalance(state.balance) : void 0;
    const status = staleDetail(account) ?? (state.updatedAtMs !== void 0 && hasData(state) ? updatedAgo(state.updatedAtMs, nowMs) : stateText(account));
    const breakdown2 = state.balance === void 0 ? "" : breakdownText(state.balance);
    const parts = [total, breakdown2 === "" ? void 0 : breakdown2, status];
    const subtitle = clip(parts.filter((part) => part !== void 0).join(" \xB7 "), MAX_LINE_CHARS);
    const actions = [
      ...leadingActions(account),
      refreshAction(account),
      { type: "pushView", title: "Rename\u2026", sfSymbol: "tag", node: renameForm(account) },
      callback(CALLBACKS.remove, "Remove", "minus.circle", { id: account.handle.id })
    ];
    return group(account, [], subtitle, actions, balanceAccessory(account) ?? stateAccessory(state));
  };
  var fullGroup = (account, nowMs) => {
    if (account.handle.kind === "api-key") return balanceFullGroup(account, nowMs);
    const { state, handle } = account;
    const updated = state.updatedAtMs !== void 0 && state.windows.length > 0 ? updatedAgo(state.updatedAtMs, nowMs) : stateText(account);
    const where = machineOf(handle) !== void 0 ? machineOf(handle) + " \xB7 " + pathOf(handle) : pathOf(handle);
    const subtitle = clip(updated === void 0 ? where : where + " \xB7 " + updated, MAX_LINE_CHARS);
    const detail = staleDetail(account);
    return group(
      account,
      fullMeters(state.windows, nowMs, detail),
      subtitle,
      [
        ...leadingActions(account),
        refreshAction(account),
        { type: "pushView", title: "Rename\u2026", sfSymbol: "tag", node: renameForm(account) },
        callback(CALLBACKS.remove, "Remove", "minus.circle", { id: handle.id })
      ]
    );
  };
  var ACCESSORY_COLOR = {
    neutral: "neutral",
    success: "success",
    warning: "warning",
    failure: "failure"
  };
  var headerAccessory = (accounts) => {
    const tops = accounts.flatMap((a) => {
      const top = highestWindow(a.state.windows);
      return top ? [top] : [];
    });
    const worst = highestWindow(tops);
    if (!worst) return [];
    const tone = worstTone(tops.map((w) => toneFor(w.percent))) ?? "neutral";
    return [
      {
        type: "Accessory",
        sfSymbol: HEADER_SYMBOL,
        text: percentText(worst.percent),
        color: ACCESSORY_COLOR[tone],
        help: "Highest usage across accounts: " + worst.label
      }
    ];
  };
  function sidebarRoot(accounts, nowMs) {
    if (accounts.length === 0) return emptyState();
    const nodes = [...headerAccessory(accounts), ...accounts.map((a) => sidebarGroup(a, nowMs))];
    return nodes;
  }
  function fullRoot(accounts, nowMs) {
    if (accounts.length === 0) return emptyState();
    return accounts.map((a) => fullGroup(a, nowMs));
  }

  // src/plugin.ts
  var SECTION_ID = "usage";
  var COMMANDS = {
    show: "show",
    addClaude: "add-claude",
    addCodex: "add-codex",
    refresh: "refresh"
  };
  var KINDS = ["claude-code", "codex"];
  var PROVIDER_IDS = PROVIDERS.map((p) => p.id);
  var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  var asKind = (v) => KINDS.find((k) => k === v) ?? null;
  var asRequest = (body) => {
    if (body.kind === "api-key") return PROVIDER_IDS.find((p) => p === body.provider) !== void 0 ? { kind: "api-key", provider: String(body.provider) } : null;
    const kind = asKind(body.kind);
    return kind ? { kind } : null;
  };
  var str = (v) => typeof v === "string" ? v : null;
  var note = (title, message, sfSymbol) => ({
    type: "EmptyState",
    title,
    ...message !== void 0 ? { message } : {},
    ...sfSymbol !== void 0 ? { sfSymbol } : {}
  });
  function createPlugin(leo2, clock) {
    const sections = /* @__PURE__ */ new Map();
    let showSlot = null;
    let started = null;
    let initialized = null;
    const draw = () => {
      const accounts = poller.accounts();
      sections.forEach((slot) => leo2.render(slot, sidebarRoot(accounts, clock.now())));
      if (showSlot) leo2.render(showSlot, fullRoot(accounts, clock.now()));
    };
    const poller = createPoller(leo2, clock, draw);
    const ready = () => {
      initialized = initialized ?? poller.init().catch((e) => {
        initialized = null;
        throw e;
      });
      return initialized;
    };
    const start = () => {
      started = started ?? ready().then(() => poller.refresh()).catch((e) => {
        started = null;
        throw e;
      });
      return started;
    };
    const safely = (what, fn) => async (...args) => {
      try {
        return await fn(...args);
      } catch (e) {
        leo2.log("error", what + " failed: " + (e instanceof Error ? e.message : String(e)));
        return void 0;
      }
    };
    const added = (handle) => handle.kind === "api-key" ? note("Added " + handle.name, "API key", "checkmark.circle.fill") : note("Added " + handle.label, handle.path, "checkmark.circle.fill");
    const addAccount = async (request, slot) => {
      const pending = request.kind === "api-key" ? leo2.credentials.add("api-key", { provider: request.provider }) : leo2.credentials.add(request.kind);
      const handle = await pending;
      if (slot?.kind === "palette") {
        leo2.render(slot, handle ? added(handle) : note("No account added", void 0, "xmark.circle"));
      }
      if (!handle) return;
      await poller.sync();
      await poller.refresh({ ids: [handle.id] });
    };
    const authorize = async (id) => {
      const pending = leo2.credentials.authorize(id);
      await pending;
      await poller.refresh({ ids: [id] });
    };
    const activate = async (slot) => {
      if (slot?.kind === "section" && slot.id === SECTION_ID) sections.set(JSON.stringify(slot), slot);
      await start();
      draw();
    };
    const command = (id, slot) => {
      switch (id) {
        case COMMANDS.addClaude:
          return addAccount({ kind: "claude-code" }, slot);
        case COMMANDS.addCodex:
          return addAccount({ kind: "codex" }, slot);
        case COMMANDS.show:
          return showUsage(slot);
        case COMMANDS.refresh:
          return refreshNow(slot);
        default: {
          const provider = PROVIDERS.find((p) => p.command === id);
          return provider ? addAccount({ kind: "api-key", provider: provider.id }, slot) : Promise.resolve();
        }
      }
    };
    const showUsage = async (slot) => {
      if (slot?.kind === "palette") showSlot = slot;
      await start();
      draw();
    };
    const refreshNow = async (slot) => {
      await start();
      await poller.refresh({ manual: true });
      if (slot?.kind === "palette") leo2.render(slot, note("Usage refreshed", void 0, "checkmark.circle.fill"));
    };
    const refreshAccount = async (id) => {
      await start();
      await poller.refresh({ ids: [id], manual: true, bypassBackoff: [id] });
    };
    const callbackHandler = (id, payload) => {
      const body = isObj(payload) ? payload : {};
      switch (id) {
        case CALLBACKS.add: {
          const request = asRequest(body);
          return request ? addAccount(request).then(() => null) : Promise.resolve(null);
        }
        case CALLBACKS.authorize: {
          const target = str(body.id);
          return target ? authorize(target).then(() => null) : Promise.resolve(null);
        }
        case CALLBACKS.refresh: {
          const target = str(body.id);
          return (target ? refreshAccount(target) : refreshNow()).then(() => null);
        }
        case CALLBACKS.remove: {
          const target = str(body.id);
          return target ? removeAccount(target).then(() => null) : Promise.resolve(null);
        }
        case CALLBACKS.rename: {
          const inner = isObj(body.payload) ? body.payload : {};
          const target = str(inner.id);
          const values = isObj(body.values) ? body.values : {};
          const label = str(values.label);
          return target && label !== null ? poller.rename(target, label).then(() => null) : Promise.resolve(null);
        }
        default:
          return Promise.resolve(null);
      }
    };
    const removeAccount = async (id) => {
      await leo2.credentials.remove(id);
      await poller.sync();
    };
    const credentialsChanged = async () => {
      await ready();
      await poller.sync();
      void poller.refresh().catch((e) => leo2.log("error", "refresh failed: " + (e instanceof Error ? e.message : String(e))));
    };
    leo2.on("credentialsChanged", safely("credentialsChanged", credentialsChanged));
    leo2.on("activate", safely("activate", activate));
    leo2.on("command", safely("command", command));
    leo2.on("callback", safely("callback", callbackHandler));
  }

  // src/main.ts
  createPlugin(leo, systemClock);
})();
