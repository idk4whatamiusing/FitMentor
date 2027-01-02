type EnvRecord = Record<string, unknown>;

function isRecord(value: unknown): value is EnvRecord {
  return typeof value === "object" && value !== null;
}

function dig(value: unknown, ...keys: string[]): EnvRecord | undefined {
  let current: unknown = value;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return isRecord(current) ? current : undefined;
}

export function getCloudflareEnv(): EnvRecord | null {
  // 1. Try globalThis.__cf_env first (set from env in server.ts, full bindings)
  const globalRecord = globalThis as unknown as EnvRecord;
  if (isRecord(globalRecord.__cf_env)) return globalRecord.__cf_env;

  const symbolStore = (name: string): unknown => {
    try {
      return (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(name)];
    } catch {
      return undefined; // ALS storage unavailable in this runtime
    }
  };

  // 2. Try TanStack Start ALS event storage
  const startStore = symbolStore("tanstack-start:event-storage") as
    { getStore?: () => unknown } | undefined;
  let startEvent: unknown;
  try {
    startEvent = startStore?.getStore?.();
  } catch {
    startEvent = undefined; // no active request context
  }
  const fromStart =
    dig(startEvent, "h3Event", "context", "cloudflare", "env") ??
    dig(startEvent, "h3Event", "context", "env") ??
    dig(startEvent, "h3Event", "req", "runtime", "cloudflare", "env");
  if (fromStart) return fromStart;

  // 3. Try Nitro event context directly
  const nitroStore = symbolStore("nitro:event-context") as { getStore?: () => unknown } | undefined;
  let nitroEvent: unknown;
  try {
    nitroEvent = nitroStore?.getStore?.();
  } catch {
    nitroEvent = undefined; // no active request context
  }
  const fromNitro =
    dig(nitroEvent, "event", "context", "cloudflare", "env") ??
    dig(nitroEvent, "event", "context", "cf");
  return fromNitro ?? null;
}

export function getEnv(name: string): string {
  const fromProcess = process.env[name];
  if (fromProcess) return fromProcess;
  const cfEnv = getCloudflareEnv() as Record<string, string> | null;
  if (cfEnv && cfEnv[name]) return cfEnv[name];
  return "";
}
