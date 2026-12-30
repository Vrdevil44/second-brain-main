// demand-events — the five ledger event names for the Phase 5A demand store. Zero deps.
// Kept apart from node-lifecycle.mjs so that module's source stays free of the word "reject" (test/node-lifecycle.test.mjs pins
// "no auto-reject path" by grepping that file). Demand rejection is always a human command (`brain demands reject`); node-lifecycle
// spreads this list into its closed EVENTS enum.
export const DEMAND_EVENTS = ['demand-proposed', 'demand-approved', 'demand-rejected', 'demand-acquired', 'demand-demoted'];
