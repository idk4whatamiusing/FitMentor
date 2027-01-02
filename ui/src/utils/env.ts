export function getCloudflareEnv(): Record<string, unknown> | null {
  // 1. Try globalThis.__cf_env first (set from env in server.ts, full bindings)
  const fromGlobal = (globalThis as any).__cf_env;
  if (fromGlobal) return fromGlobal;
  // 2. Try TanStack Start ALS event storage
  try {
    const key = Symbol.for("tanstack-start:event-storage");
    const store = (globalThis as any)[key]?.getStore?.();
    const event: any = store?.h3Event;
    if (event?.context?.cloudflare?.env) return event.context.cloudflare.env;
    if (event?.context?.env) return event.context.env;
    if (event?.req?.runtime?.cloudflare?.env) return event.req.runtime.cloudflare.env;
  } catch {}
  // 3. Try Nitro event context directly
  try {
    const key = Symbol.for("nitro:event-context");
    const store = (globalThis as any)[key]?.getStore?.();
    const event: any = store?.event;
    if (event?.context?.cloudflare?.env) return event.context.cloudflare.env;
    if (event?.context?.cf) return event.context.cf;
  } catch {}
  return null;
}

export function getEnv(name: string): string {
  const fromProcess = process.env[name];
  if (fromProcess) return fromProcess;
  const cfEnv = getCloudflareEnv() as Record<string, string> | null;
  if (cfEnv && cfEnv[name]) return cfEnv[name];
  return "";
}
