# Living Brain orb (ui/orb)

Synthetic data only. A 3D orb of documentation facts. Rings and badges show what is stale or missing.
Click one, or press N / P to step through the open questions, and answer it.

## Run

```
npm install
npm run build
npm test
```

Live data: start the backend from the repo root (`npm run dev:backend`, port 3000), then serve the orb
on the one origin the backend allows (`npm run serve`, http://127.0.0.1:4173). The wifi icon turns green.
Stop the old portal first if it holds port 4173, or set `PORTAL_ORIGINS` on the backend to another origin.

If the backend is down, the orb shows built-in sample data and an amber icon. It looks again every 15 seconds,
or when you click the icon. Opening `dist/index.html` by double-click always runs on sample data, because the
backend does not allow the `file://` origin.

Override the backend address at build time with `VITE_MSP_API` in `.env.local` (never committed).

## Layout

- `src/data`: `DataSource` seam, `LiveSource` (contract in `docs/msp-api-contract.md`), `SyntheticSource` (mock), `HybridSource` (live first, mock fallback), `graph.ts` (typed graph adapter)
- `src/scene`: Three.js orb and its pure math
- `src/ui`: summary strip, open-question queue, answer panel, keyboard flow
- `tests`: vitest
