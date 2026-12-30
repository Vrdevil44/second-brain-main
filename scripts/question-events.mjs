// question-events — the three ledger event names for the Phase 5E question funnel. Zero deps.
// Kept apart from node-lifecycle.mjs (the demand-events.mjs precedent): node-lifecycle.mjs spreads this list into its
// closed EVENTS enum, and stays free of funnel vocabulary. Question events are queued/asked/answered — there is no
// escalate event; the read-only sweep IS the escalation (it surfaces, never sends).
export const QUESTION_EVENTS = ['question-queued', 'question-asked', 'question-answered'];
