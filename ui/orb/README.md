# Living Brain orb (ui/orb)

Synthetic data only. A 3D orb of documentation facts. Rings and badges show what is stale or missing.
Click one, or press N / P to step through the open questions, and answer it.

## Run

```
npm install
npm run build
npm test
```

The orb is a secondary theme reference only. The main experience is the original Second Brain
3D graph portal at http://127.0.0.1:4173; the orb serves at http://127.0.0.1:4174 and never
takes the portal's port.

Live data: easiest is `npm run dev:all` from the repo root, which boots portal (4173), backend
(3000) and orb (4174) together and allows both origins. Standalone: start the backend with
`PORTAL_ORIGINS=http://127.0.0.1:4173,http://127.0.0.1:4174 npm run dev:backend` from the repo
root, then `npm run serve` here (http://127.0.0.1:4174). The wifi icon turns green.

If the backend is down, the orb shows built-in sample data and an amber icon. It looks again every 15 seconds,
or when you click the icon. Opening `dist/index.html` by double-click always runs on sample data, because the
backend does not allow the `file://` origin.

Override the backend address at build time with `VITE_MSP_API` in `.env.local` (never committed).

## Layout

- `src/data`: `DataSource` seam, `LiveSource` (contract in `docs/msp-api-contract.md`), `SyntheticSource` (mock), `HybridSource` (live first, mock fallback), `graph.ts` (typed graph adapter)
- `src/scene`: Three.js orb and its pure math
- `src/ui`: summary strip, open-question queue, answer panel, keyboard flow
- `tests`: vitest
