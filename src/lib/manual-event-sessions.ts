import { z } from "zod";
import type { ValueUnit } from "./event-operations";

export const manualSessionKinds = ["heat", "flight", "running_order", "lobby"] as const;
export const manualSessionLabels = { heat: "Heat / race", flight: "Field event group", running_order: "Performance order", lobby: "Battle Royale lobby" } as const;
export type ManualSessionKind = typeof manualSessionKinds[number];
export type ManualSessionEntrant = {
  id: string; label: string; position: number; status: "valid" | "dns" | "dnf" | "dq";
  placing: number | null; value: number | null; kills: number | null;
};
export type ManualSession = {
  id: string; kind: ManualSessionKind; title: string; venue: string; starts_at: string;
  reporting_at: string | null; ends_at: string | null; state: string; version: number;
  unit: ValueUnit | null; entrants: ManualSessionEntrant[];
};

const timing = {
  title: z.string().trim().min(1).max(100),
  venue: z.string().trim().min(1).max(160),
  startsAt: z.string().datetime(),
  reportingAt: z.string().datetime().nullable(),
  endsAt: z.string().datetime().nullable(),
};
const reference = { sessionId: z.string().uuid(), version: z.number().int().positive() };
const reason = z.string().trim().min(1).max(500);
export const manualSessionCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), ...timing, kind: z.enum(manualSessionKinds), entrants: z.array(z.string().uuid()).max(100) }),
  z.object({ action: z.literal("reschedule"), ...reference, ...timing, reason }),
  z.object({ action: z.literal("cancel"), ...reference, reason }),
  z.object({
    action: z.literal("score"), ...reference, reason: reason.optional(), results: z.array(z.object({
      id: z.string().uuid(),
      status: z.enum(["valid", "dns", "dnf", "dq"]),
      placing: z.number().int().positive().nullable(),
      value: z.string().regex(/^\d{1,12}(?:\.\d{1,3})?$/).nullable(),
      kills: z.number().int().min(0).max(999).nullable(),
    })).min(1).max(100),
  }),
]);
