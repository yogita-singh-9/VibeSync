import type { RoomDashboard, RoomRecord } from "./api";

export function friendlyRole(role: string): string {
  switch (role) {
    case "LEAD":
      return "Lead";
    case "WORKER":
      return "Developer";
    case "TESTER":
      return "Tester";
    case "TEACHER":
      return "Teacher";
    default:
      if (role.startsWith("CUSTOM:")) {
        return role
          .slice(7)
          .toLowerCase()
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase());
      }
      return role;
  }
}

export function roleBadgeTone(role: string): string {
  switch (role) {
    case "LEAD":
      return "bg-violet-500/15 text-violet-300 border-violet-500/25";
    case "WORKER":
      return "bg-sky-500/15 text-sky-300 border-sky-500/25";
    case "TESTER":
      return "bg-amber-500/15 text-amber-300 border-amber-500/25";
    case "TEACHER":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/25";
    default:
      return "bg-zinc-800 text-zinc-300 border-zinc-700";
  }
}

export function friendlyAgentName(handle: string, selfHandle?: string, selfBotName?: string | null): string {
  if (selfHandle && handle === selfHandle && selfBotName) {
    return selfBotName;
  }
  if (/^bot\d{10,}$/i.test(handle)) {
    return selfHandle && handle === selfHandle ? "Your Bot" : "Teammate Bot";
  }
  return handle
    .replace(/-bot$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function avatarInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

const AVATAR_PALETTE = [
  "bg-violet-600/80 text-violet-50",
  "bg-sky-600/80 text-sky-50",
  "bg-emerald-600/80 text-emerald-50",
  "bg-amber-600/80 text-amber-50",
  "bg-rose-600/80 text-rose-50",
  "bg-indigo-600/80 text-indigo-50",
];

export function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(h) % AVATAR_PALETTE.length]!;
}

export function friendlyRoomPhase(room: RoomRecord): { label: string; tone: string } {
  if (room.paused) {
    return { label: "Paused", tone: "bg-amber-500/15 text-amber-300 border-amber-500/25" };
  }
  if (room.phase === "SETUP" || room.phase === "NEGOTIATION") {
    return { label: "Setting Up", tone: "bg-zinc-800 text-zinc-300 border-zinc-700" };
  }
  return { label: "In Progress", tone: "bg-emerald-500/15 text-emerald-300 border-emerald-500/25" };
}

export function friendlyTaskStatus(
  st: string,
  qaVerdict?: string
): { label: string; tone: string; dot: string } {
  if (st === "MERGED") {
    return { label: "Done", tone: "bg-emerald-500/15 text-emerald-300 border-emerald-500/25", dot: "bg-emerald-400" };
  }
  if (qaVerdict === "FAIL" || st === "CHANGES_REQ" || st === "BLOCKED") {
    return { label: "Needs Fix", tone: "bg-rose-500/15 text-rose-300 border-rose-500/25", dot: "bg-rose-400" };
  }
  if (st === "READY_FOR_QA" || st === "QA_ACTIVE" || qaVerdict === "AWAITING_QA") {
    return { label: "Testing", tone: "bg-amber-500/15 text-amber-300 border-amber-500/25", dot: "bg-amber-400" };
  }
  if (st === "IN_PROGRESS") {
    return { label: "Working", tone: "bg-sky-500/15 text-sky-300 border-sky-500/25", dot: "bg-sky-400" };
  }
  return { label: "Queued", tone: "bg-zinc-800 text-zinc-300 border-zinc-700", dot: "bg-zinc-400" };
}

export function formatMinutes(mins: number): string {
  if (!mins || mins <= 0) return "—";
  if (mins < 60) return `${mins}m left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h left` : `${h}h ${m}m left`;
}

export function hasPendingPlanApproval(snapshot: RoomDashboard): {
  pending: boolean;
  targets: Array<"MANIFEST" | "CONTRACT">;
} {
  const targets: Array<"MANIFEST" | "CONTRACT"> = [];
  const manifestData = snapshot.manifest?.data as { status?: string } | undefined;
  const manifestTs = snapshot.manifest?.ts ?? 0;
  const manifestApproved = snapshot.gates.some(
    (g) => g.target === "MANIFEST" && g.status === "APPROVED" && g.ts >= manifestTs
  );
  if (manifestData?.status === "DRAFT" && !manifestApproved && snapshot.room.phase !== "LOCKED") {
    targets.push("MANIFEST");
  }

  const proposedContracts = snapshot.contracts.filter(
    (c) => String((c.data as { status?: string }).status ?? "") === "PROPOSED"
  );
  if (proposedContracts.length > 0) {
    const newestProposedTs = Math.max(...proposedContracts.map((c) => c.ts));
    const contractApproved = snapshot.gates.some(
      (g) => g.target === "CONTRACT" && g.status === "APPROVED" && g.ts >= newestProposedTs
    );
    if (!contractApproved) {
      targets.push("CONTRACT");
    }
  }

  return { pending: targets.length > 0, targets };
}
