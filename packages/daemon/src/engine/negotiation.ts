import crypto from "node:crypto";
import type { RoleBidPayload, RoleId } from "@agentroom/schemas";

export interface BidEntry {
  botId: string;
  botHandle: string;
  msgId: string;
  ts: number;
  payload: RoleBidPayload;
}

export interface RankedCandidate {
  botId: string;
  botHandle: string;
  round: 1 | 2;
  preferred: RoleId[];
  canLead: boolean;
  tier: string;
  ctxK: number;
  toolCount: number;
  hash: string;
  score: number;
  assignedRole: RoleId;
}

export interface NegotiationResult {
  round: 0 | 1 | 2;
  finalized: boolean;
  consensusMatch: boolean;
  tieBreakerUsed: boolean;
  leadBotId: string | null;
  leadBotHandle: string | null;
  assignments: Record<string, RoleId>; // botHandle -> RoleId
  assignmentsByBotId: Record<string, RoleId>;
  ranking: RankedCandidate[];
  bidCount: number;
}

const TIER_SCORE: Record<string, number> = {
  XL: 4,
  L: 3,
  M: 2,
  S: 1,
};

export function computeTieBreakerHash(roomId: string, botId: string): string {
  return crypto.createHash("sha256").update(`${roomId}:${botId}`).digest("hex").slice(0, 8);
}

/**
 * Computes a numeric display score reflecting capability strength.
 * Actual comparison uses the strict lexicographic tuple:
 * can_lead -> tier -> ctx_k -> toolCount -> ascending sha256(roomId:botId).
 */
export function computeCapabilityScore(bid: RoleBidPayload): number {
  const tier = TIER_SCORE[bid.cap.tier] ?? 1;
  const leadBonus = bid.cap.can_lead ? 1000 : 0;
  return leadBonus + tier * 100 + Math.min(99, Math.round(bid.cap.ctx_k / 20)) + bid.cap.tools.length;
}

function compareCandidates(a: Omit<RankedCandidate, "assignedRole">, b: Omit<RankedCandidate, "assignedRole">): number {
  if (a.canLead !== b.canLead) return a.canLead ? -1 : 1;
  const tierDiff = (TIER_SCORE[b.tier] ?? 1) - (TIER_SCORE[a.tier] ?? 1);
  if (tierDiff !== 0) return tierDiff;
  if (b.ctxK !== a.ctxK) return b.ctxK - a.ctxK;
  if (b.toolCount !== a.toolCount) return b.toolCount - a.toolCount;
  // Deterministic ascending hash tie-breaker
  return a.hash.localeCompare(b.hash);
}

/**
 * Resolves roles deterministically from up to 2 rounds of ROLE_BID messages.
 * Guarantees every daemon computes the exact same role map with zero extra LLM turns.
 */
export function resolveRoleNegotiation(roomId: string, bids: BidEntry[]): NegotiationResult {
  if (bids.length === 0) {
    return {
      round: 0,
      finalized: false,
      consensusMatch: false,
      tieBreakerUsed: false,
      leadBotId: null,
      leadBotHandle: null,
      assignments: {},
      assignmentsByBotId: {},
      ranking: [],
      bidCount: 0,
    };
  }

  // Keep latest bid per immutable Discord Bot ID (Round 2 supersedes Round 1)
  const latestByBotId = new Map<string, BidEntry>();
  let maxRound: 1 | 2 = 1;
  const round2Commits: Array<Record<string, RoleId>> = [];

  for (const b of bids) {
    if (b.payload.rnd === 2) maxRound = 2;
    const key = b.botId || b.botHandle;
    const prev = latestByBotId.get(key);
    if (!prev || b.payload.rnd > prev.payload.rnd || (b.payload.rnd === prev.payload.rnd && b.ts >= prev.ts)) {
      latestByBotId.set(key, b);
    }
    if (b.payload.rnd === 2 && b.payload.commit && Object.keys(b.payload.commit).length > 0) {
      round2Commits.push(b.payload.commit);
    }
  }

  // Prepare sortable candidates
  const rawCandidates: Array<Omit<RankedCandidate, "assignedRole">> = [...latestByBotId.values()].map(
    (entry) => ({
      botId: entry.botId,
      botHandle: entry.botHandle,
      round: entry.payload.rnd,
      preferred: entry.payload.pref,
      canLead: entry.payload.cap.can_lead,
      tier: entry.payload.cap.tier,
      ctxK: entry.payload.cap.ctx_k,
      toolCount: entry.payload.cap.tools.length,
      hash: entry.payload.hash ?? computeTieBreakerHash(roomId, entry.botId),
      score: computeCapabilityScore(entry.payload),
    })
  );

  rawCandidates.sort(compareCandidates);

  // Detect whether top two eligible candidates tied on capability metrics
  let tieBreakerUsed = false;
  if (rawCandidates.length >= 2) {
    const a = rawCandidates[0]!;
    const b = rawCandidates[1]!;
    if (
      a.canLead === b.canLead &&
      a.tier === b.tier &&
      a.ctxK === b.ctxK &&
      a.toolCount === b.toolCount
    ) {
      tieBreakerUsed = true;
    }
  }

  // Check if Round 2 commit maps unanimously agree
  let consensusMatch = false;
  const assignments: Record<string, RoleId> = {};
  if (round2Commits.length > 0) {
    const canonical = (m: Record<string, RoleId>) =>
      JSON.stringify(
        Object.keys(m)
          .sort()
          .reduce<Record<string, RoleId>>((acc, k) => {
            acc[k] = m[k]!;
            return acc;
          }, {})
      );
    const firstKey = canonical(round2Commits[0]!);
    consensusMatch = round2Commits.every((c) => canonical(c) === firstKey);
    if (consensusMatch) {
      const agreed = round2Commits[0]!;
      // Support both immutable botId-keyed commit maps (preferred) and legacy botHandle-keyed maps
      const allPresentById = rawCandidates.every((c) => Boolean(agreed[c.botId]));
      const allPresentByHandle = rawCandidates.every((c) => Boolean(agreed[c.botHandle]));
      if (allPresentById) {
        for (const c of rawCandidates) {
          assignments[c.botHandle] = agreed[c.botId]!;
        }
      } else if (allPresentByHandle) {
        Object.assign(assignments, agreed);
      } else {
        consensusMatch = false;
      }
    }
  }

  // Deterministic assignment fallback (always converges in <= 2 rounds)
  if (!consensusMatch) {
    const unassigned = new Set(rawCandidates.map((c) => c.botHandle));

    // 1. Pick LEAD: prefer candidate whose first preference is LEAD and canLead
    const leadCandidate =
      rawCandidates.find((c) => c.canLead && c.preferred[0] === "LEAD") ??
      rawCandidates.find((c) => c.canLead && c.preferred.includes("LEAD")) ??
      rawCandidates.find((c) => c.canLead) ??
      rawCandidates[0]!;
    assignments[leadCandidate.botHandle] = "LEAD";
    unassigned.delete(leadCandidate.botHandle);

    // 2. Pick TESTER (if >= 2 agents and someone prefers TESTER or has TESTS/can fill QA)
    if (unassigned.size >= 2) {
      const testerCandidate =
        rawCandidates.find((c) => unassigned.has(c.botHandle) && c.preferred[0] === "TESTER") ??
        rawCandidates.find((c) => unassigned.has(c.botHandle) && c.preferred.includes("TESTER"));
      if (testerCandidate) {
        assignments[testerCandidate.botHandle] = "TESTER";
        unassigned.delete(testerCandidate.botHandle);
      }
    } else if (unassigned.size === 1) {
      const only = rawCandidates.find((c) => unassigned.has(c.botHandle))!;
      assignments[only.botHandle] = only.preferred[0] === "TESTER" ? "TESTER" : "WORKER";
      unassigned.delete(only.botHandle);
    }

    // 3. Assign remaining bots (honoring explicit TEACHER / CUSTOM:* / WORKER preferences)
    for (const c of rawCandidates) {
      if (!unassigned.has(c.botHandle)) continue;
      const topPref = c.preferred[0];
      if (topPref && topPref !== "LEAD") {
        assignments[c.botHandle] = topPref;
      } else {
        assignments[c.botHandle] = "WORKER";
      }
      unassigned.delete(c.botHandle);
    }
  }

  const assignmentsByBotId: Record<string, RoleId> = {};
  const ranking: RankedCandidate[] = rawCandidates.map((c) => {
    const assignedRole = assignments[c.botHandle] ?? "WORKER";
    assignmentsByBotId[c.botId] = assignedRole;
    return { ...c, assignedRole };
  });

  const leadEntry = ranking.find((r) => r.assignedRole === "LEAD") ?? null;

  return {
    round: maxRound,
    finalized: maxRound >= 2,
    consensusMatch,
    tieBreakerUsed,
    leadBotId: leadEntry?.botId ?? null,
    leadBotHandle: leadEntry?.botHandle ?? null,
    assignments,
    assignmentsByBotId,
    ranking,
    bidCount: bids.length,
  };
}
