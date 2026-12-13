/**
 * Pure routing logic for the default agent (no database, no network, no secrets).
 * Decides the order in which candidate models are tried for a given kind of question.
 */
export const KEY_MARK = '🔑';

/** True only for a real value: non-empty and not a leftover 🔑 placeholder. */
export function isConfiguredValue(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && !v.includes(KEY_MARK);
}

export interface RouteCandidate {
  id: string;
  vendor: string;
  name: string;
  capabilities: string[];
  /** Dedicated (config-file) candidates always rank ahead of API Manager helpers on ties. */
  dedicated: boolean;
}

export interface RouteSignals {
  intent: string;
  hasImage?: boolean;
  isHealthy: (id: string) => boolean;
  table: Record<string, string[]>;
}

export type Routed<T> = T & { reason: string };

function family(vendor: string): string {
  return vendor === 'gemini-system' ? 'google' : vendor;
}

/**
 * Orders candidates: hard capability rules first, then the owner's routing table,
 * dedicated before helpers, healthy before cooling-down. Unhealthy ones stay as last resorts.
 */
export function routeAgentCandidates<T extends RouteCandidate>(
  candidates: T[],
  signals: RouteSignals
): Array<Routed<T>> {
  const needsVision = signals.intent === 'vision' || Boolean(signals.hasImage);
  const eligible = candidates.filter((c) => !needsVision || c.capabilities.includes('vision'));
  const prefs = signals.table[signals.intent] || signals.table.general || [];

  const scored = eligible.map((c, index) => {
    const pref = prefs.indexOf(family(c.vendor));
    return {
      c,
      index,
      healthy: signals.isHealthy(c.id),
      prefRank: pref === -1 ? prefs.length : pref,
    };
  });

  scored.sort((a, b) => {
    if (a.healthy !== b.healthy) return a.healthy ? -1 : 1;
    if (a.c.dedicated !== b.c.dedicated) return a.c.dedicated ? -1 : 1;
    if (a.prefRank !== b.prefRank) return a.prefRank - b.prefRank;
    return a.index - b.index;
  });

  return scored.map((s, pos) => {
    let reason: string;
    if (!s.healthy) reason = 'Last resort: recently failed and is cooling down';
    else if (pos === 0 && scored.some((x) => !x.healthy)) reason = 'Used first because another model recently failed and is cooling down';
    else if (pos === 0 && s.prefRank < prefs.length) reason = `Preferred for ${signals.intent} questions by the routing table`;
    else if (pos === 0) reason = 'Default first choice';
    else reason = 'Failover candidate';
    if (needsVision) reason += ' (supports images)';
    return { ...s.c, reason };
  });
}
