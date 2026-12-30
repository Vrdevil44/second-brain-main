// shortcoming-events — the four ledger event names for the Phase 6B shortcomings ledger. Zero deps.
// Kept apart from node-lifecycle.mjs (the question-events.mjs / demand-events.mjs precedent): node-lifecycle.mjs spreads this
// list into its closed EVENTS enum and stays free of shortcomings vocabulary.
export const SHORTCOMING_EVENTS = ['shortcoming-candidate', 'shortcoming-accepted', 'shortcoming-rejected', 'shortcoming-resolved'];
