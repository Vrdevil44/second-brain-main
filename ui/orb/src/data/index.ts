import type { DataSource } from './DataSource';
import { HybridSource } from './HybridSource';
import { LiveSource } from './LiveSource';

// Live synthetic MSP backend on loopback first, local synthetic mock as the automatic fallback.
// Override the address at build time with VITE_MSP_API in .env.local (never committed).
const BASE = (import.meta.env?.VITE_MSP_API as string | undefined) ?? 'http://127.0.0.1:3000';

export function createSource(token: () => string | null = () => null): HybridSource {
  return new HybridSource(new LiveSource(BASE, (...a) => fetch(...a), 3000, token));
}
export type { DataSource };
export * from './types';
