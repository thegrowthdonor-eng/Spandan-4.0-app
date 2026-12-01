import { manualSessionCommand } from "@/lib/manual-event-sessions";
import { z } from "zod";

/**
 * A UG roll number is an identifier, not a free-form college code. Keeping one
 * canonical, digits-only form makes sign-up and sign-in hash the same identity.
 */
export const rollNumberSchema = z.string().trim().regex(/^(?:[1-9]|[1-9]\d|100)$/, {
  message: "Roll number must be a number from 1 to 100, without leading zeroes.",
});

export const signInSchema = z.union([z.object({
  mode: z.literal("ug").optional(),
  batch: z.string().trim().min(1).max(80),
  rollNumber: rollNumberSchema,
  password: z.string().min(8).max(256),
}), z.object({ mode: z.literal("senior"), phone: z.string().trim().min(10).max(20), password: z.string().min(8).max(256) })]);

export type SignInInput = z.infer<typeof signInSchema>;

export function extractRollNumberInt(roll: string): number | null {
  const parsed = rollNumberSchema.safeParse(roll);
  return parsed.success ? Number(parsed.data) : null;
}

export function isValidRollNumber(roll: string): boolean {
  const num = extractRollNumberInt(roll);
  return num !== null && num >= 1 && num <= 100;
}

export const signUpSchema = z.object({
  fullName: z.string().trim().min(1).max(100),
  batchId: z.string().uuid(),
  rollNumber: rollNumberSchema,
  phone: z.string().trim().min(10).max(20),
  gender: z.enum(["male", "female", "other", "prefer_not_to_say"]),
  password: z.string().min(8).max(256),
});

export const recoveryIssueSchema = z.object({
  profileId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});

export const recoveryRedeemSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().min(8).max(256),
});

export const eventApplicationSchema = z.object({
  eventId: z.string().uuid(),
  idempotencyKey: z.string().uuid(),
  answers: z.record(z.string(), z.string().trim().max(500)).default({}),
  additionalDetails: z.string().trim().max(2000).optional(),
});

export const applicationWithdrawSchema = z.object({
  applicationId: z.string().uuid(),
});

export const activationUpdateSchema = z.object({
  editionId: z.string().uuid(),
  profileId: z.string().uuid(),
  state: z.enum(["active", "rejected", "suspended"]),
  reason: z.string().trim().max(500).optional(),
  ledgerReference: z.string().trim().max(120).optional(),
});

export const profileRemovalSchema = z.object({
  profileId: z.string().uuid(),
});

export const applicationReviewSchema = z.object({
  applicationId: z.string().uuid(),
  state: z.enum(["approved", "rejected", "waitlisted"]),
  reason: z.string().trim().max(500).optional(),
}).superRefine((value, context) => {
  if (value.state === "rejected" && !value.reason) context.addIssue({ code: z.ZodIssueCode.custom, message: "A rejection reason is required." });
});

export const soloSelectionSchema = z.object({
  applicationId: z.string().uuid(),
  state: z.enum(["selected", "reserve", "not_selected"]),
  reason: z.string().trim().max(500).optional(),
});

export const bulkApplicationReviewSchema = z.object({
  applicationIds: z.array(z.string().uuid()).min(1).max(100),
  state: z.enum(["approved", "rejected", "waitlisted"]),
  reason: z.string().trim().max(500).optional(),
}).superRefine((value, context) => {
  if (value.state === "rejected" && !value.reason) context.addIssue({ code: z.ZodIssueCode.custom, message: "A rejection reason is required." });
});

export const bulkSoloSelectionSchema = z.object({
  applicationIds: z.array(z.string().uuid()).min(1).max(100),
  state: z.enum(["selected", "reserve", "not_selected"]),
  reason: z.string().trim().max(500).optional(),
});

const fixtureEntrantSchema = z.object({ kind: z.enum(["application", "group", "manual"]), id: z.string().uuid() }).strict();
const fixtureFields = {
  stage: z.string().trim().min(1).max(100),
  participantA: fixtureEntrantSchema.optional(), participantB: fixtureEntrantSchema.optional(),
  participantALabel: z.string().trim().min(1).max(160).optional(), participantBLabel: z.string().trim().min(1).max(160).optional(),
  venue: z.string().trim().max(160).optional(), reportingAt: z.string().datetime().nullable(), startsAt: z.string().datetime().nullable(),
};
const fixtureItemSchema = z.object(fixtureFields);
function validateFixture(value: z.infer<typeof fixtureItemSchema>, context: z.RefinementCtx) {
  const typed = !!value.participantA && !!value.participantB && !value.participantALabel && !value.participantBLabel;
  const legacy = !value.participantA && !value.participantB && !!value.participantALabel && !!value.participantBLabel;
  if (!typed && !legacy) context.addIssue({ code: "custom", message: "Choose both roster opponents." });
  if ((typed && (value.participantA!.kind !== value.participantB!.kind || value.participantA!.id === value.participantB!.id)) || (legacy && value.participantALabel === value.participantBLabel)) context.addIssue({ code: "custom", message: "Choose two different opponents of the same format." });
  if (value.reportingAt && (!value.startsAt || Date.parse(value.reportingAt) > Date.parse(value.startsAt))) context.addIssue({ code: "custom", message: "Reporting time must be before match start." });
}

export const fixtureCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("manual_session"), eventId: z.string().uuid(), session: manualSessionCommand }),
  z.object({
    action: z.literal("save_roster"),
    eventId: z.string().uuid(),
    entrants: z.array(z.object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(100),
      batchId: z.string().uuid().nullable(),
      captain: z.string().trim().max(100).nullable(),
      members: z.array(z.string().trim().min(1).max(100)).max(200),
    })).min(1).max(100),
  }),
  z.object({ action: z.literal("start"), fixtureId: z.string().uuid() }),
  z.object({ ...fixtureFields, action: z.literal("create"), eventId: z.string().uuid() }).superRefine(validateFixture),
  z.object({
    action: z.literal("manual_create"), eventId: z.string().uuid(), requestId: z.string().uuid(),
    stage: fixtureFields.stage, participantALabel: fixtureFields.participantALabel.unwrap(), participantBLabel: fixtureFields.participantBLabel.unwrap(),
    venue: fixtureFields.venue, startsAt: fixtureFields.startsAt, reportingAt: fixtureFields.reportingAt,
    deviceId: z.string().uuid().nullable(),
  }).strict().superRefine((value, context) => {
    validateFixture(value, context);
    if (!value.deviceId && !value.startsAt) context.addIssue({ code: "custom", message: "Choose an IST match time." });
  }),
  z.object({
    action: z.literal("reschedule"),
    fixtureId: z.string().uuid(),
    reportingAt: z.string().datetime().nullable(),
    startsAt: z.string().datetime().nullable(),
    venue: z.string().trim().max(160).optional(),
    reason: z.string().trim().min(1).max(500),
  }).superRefine((value, context) => {
    if (value.reportingAt && value.startsAt && new Date(value.reportingAt).getTime() > new Date(value.startsAt).getTime()) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Reporting time must be before or equal to match start." });
    }
  }),
  z.object({
    action: z.literal("score"),
    fixtureId: z.string().uuid(),
    expectedVersion: z.number().int().min(0),
    scorePayload: z.record(z.string(), z.unknown()),
    status: z.enum(["scheduled", "live", "paused", "final", "cancelled"]),
  }),
  z.object({
    action: z.literal("reminders"),
    fixtureId: z.string().uuid(),
    body: z.string().trim().max(500).optional(),
  }),
  z.object({
    action: z.literal("delete"),
    fixtureId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("bulk_create"),
    eventId: z.string().uuid(),
    fixtures: z.array(fixtureItemSchema.superRefine(validateFixture)).min(1).max(50),
  }),
]);

// Keep old schema for backwards compatibility
export const fixtureCreateSchema = z.object({ ...fixtureFields, eventId: z.string().uuid() }).superRefine(validateFixture);

export const helpThreadSchema = z.object({
  editionId: z.string().uuid(),
  subject: z.string().trim().min(1).max(160),
  message: z.string().trim().min(1).max(5000),
});

export const feedbackSchema = z.object({
  editionId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000),
});

export const publicNoticeSchema = z.object({
  editionId: z.string().uuid(),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(5000),
  urgency: z.enum(["normal", "important", "urgent"]),
  expiresAt: z.string().datetime().nullable(),
});

export const committeeRoleSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("assign"),
    profileId: z.string().uuid(),
    role: z.enum(["main_admin", "treasurer", "event_editor", "event_head", "notice_publisher", "event_coordinator"]),
    eventId: z.string().uuid().nullable(),
    eventCategory: z.enum(["sport", "cultural", "literary", "creative", "other"]).nullable(),
  }).superRefine((value, context) => {
    const hasEvent = Boolean(value.eventId);
    const hasCategory = Boolean(value.eventCategory);
    if (value.role === "event_coordinator" && (!hasEvent || hasCategory)) context.addIssue({ code: z.ZodIssueCode.custom, message: "Choose one event only for an Event Coordinator." });
    if (value.role === "event_head" && (!hasCategory || hasEvent)) context.addIssue({ code: z.ZodIssueCode.custom, message: "Choose one category only for an Event Head." });
    if (!["event_coordinator", "event_head"].includes(value.role) && (hasEvent || hasCategory)) context.addIssue({ code: z.ZodIssueCode.custom, message: "This role does not use an event scope." });
  }),
  z.object({ action: z.literal("revoke"), assignmentId: z.string().uuid() }),
]);

const optionalWebUrl = z
  .string()
  .trim()
  .max(1000)
  .optional()
  .nullable()
  .transform((val) => {
    if (!val || val === "") return null;
    return val;
  })
  .refine(
    (val) => {
      if (val === null) return true;
      try {
        const u = new URL(val);
        return u.protocol === "http:" || u.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "Must be a valid web image URL starting with http:// or https://" }
  );

export const resultSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("publish"),
    eventId: z.string().uuid(),
    expectedVersion: z.number().int().nonnegative().default(0),
    positions: z.array(z.object({
      placing: z.number().int().min(1),
      applicationId: z.string().uuid().optional().nullable(),
      groupId: z.string().uuid().optional().nullable(),
      manualEntrantId: z.string().uuid().optional().nullable(),
      batchId: z.string().uuid().optional().nullable(),
      note: z.string().trim().max(500).optional().nullable(),
      finalValue: z.string().trim().regex(/^\d{1,12}(?:\.\d{1,3})?$/).nullable().optional(),
    }).refine((val) => [val.applicationId, val.groupId, val.manualEntrantId, val.batchId].filter(Boolean).length === 1, {
      message: "Each placing requires a participant, team, or batch.",
    })).min(1),
    reason: z.string().trim().max(500).optional(),
    podiumPhotoUrl: optionalWebUrl,
    podiumCaption: z.string().trim().max(500).optional().nullable(),
  }),
  z.object({
    action: z.literal("setPointRules"),
    eventId: z.string().uuid(),
    rules: z.array(z.object({
      placing: z.number().int().min(1),
      points: z.number().int().min(0),
    })).min(1),
  }),
]);

export const helpStaffSchema = z.object({
  threadId: z.string().uuid(),
  action: z.enum(["assign_self", "resolve", "close"]),
  reply: z.string().trim().max(5000).optional(),
});

const optionalDateTime = z.string().datetime().nullable();
export const festivalSetupSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("setRegistrationWindow"),
    editionId: z.string().uuid(),
    applicationOpensAt: z.string().datetime(),
    applicationClosesAt: z.string().datetime(),
  }).refine((value) => value.applicationClosesAt > value.applicationOpensAt, {
    message: "Registration closing time must be after opening time.",
  }),
  z.object({
    action: z.literal("createEvent"), editionId: z.string().uuid(), title: z.string().trim().min(1).max(160),
    category: z.enum(["sport", "cultural", "literary", "creative", "other"]), format: z.enum(["solo", "pair", "group", "sport"]),
    division: z.enum(["boys", "girls", "open"]).default("open"),
    scoreTemplate: z.enum(["generic", "cricket", "football", "badminton", "basketball", "set_based"]), summary: z.string().trim().max(600), venue: z.string().trim().max(160).optional(),
    capacity: z.number().int().positive().nullable(), startsAt: optionalDateTime,
    posterUrl: optionalWebUrl,
  }),
  z.object({
    action: z.literal("setEventState"),
    eventId: z.string().uuid(),
    state: z.enum(["draft", "published", "open", "closed", "ongoing", "completed", "cancelled"]),
  }),
  z.object({ action: z.literal("deleteEvent"), eventId: z.string().uuid() }),
  z.object({
    action: z.literal("updateEventFull"),
    eventId: z.string().uuid(),
    title: z.string().trim().min(1).max(160),
    summary: z.string().trim().max(600),
    rules: z.string().trim().max(20000),
    venue: z.string().trim().max(160),
    capacity: z.number().int().positive().nullable(),
    waitlistEnabled: z.boolean(),
    startsAt: optionalDateTime,
    reportingAt: optionalDateTime.optional(),
    endsAt: optionalDateTime.optional(),
    rosterLockAt: optionalDateTime.optional(),
    eligibility: z.record(z.string(), z.unknown()).default({}),
    applicationQuestions: z.array(z.object({
      key: z.string().trim().min(1).max(80),
      label: z.string().trim().min(1).max(200),
      type: z.enum(["text", "select"]),
      required: z.boolean().default(false),
      options: z.array(z.string().trim().min(1).max(200)).optional(),
    }).superRefine((question, context) => {
      if (question.type === "select") {
        if (!question.options || question.options.length === 0) {
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Select questions need at least one option." });
        } else if (new Set(question.options).size !== question.options.length) {
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Select question options must be unique." });
        }
      } else if (question.options?.length) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Text questions cannot define select options." });
      }
    })).default([]),
    groupMinSize: z.number().int().positive().nullable(),
    groupMaxSize: z.number().int().positive().nullable(),
    batchRestricted: z.boolean(),
    posterUrl: optionalWebUrl,
  }).superRefine((value, context) => {
    if (value.groupMinSize && value.groupMaxSize && value.groupMaxSize < value.groupMinSize)
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Group max size must be at least the minimum." });
    if (new Set(value.applicationQuestions.map((question) => question.key)).size !== value.applicationQuestions.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Every application question needs a unique key." });
    }
  }),
]);

export const pollVoteSchema = z.object({
  pollId: z.string().uuid(),
  optionId: z.string().uuid(),
});

export const pollCreateSchema = z.object({
  editionId: z.string().uuid(),
  question: z.string().trim().min(1).max(300),
  opensAt: z.string().datetime(),
  closesAt: z.string().datetime(),
  options: z.array(z.string().trim().min(1).max(160)).min(2).max(10),
  showTotals: z.boolean().default(false),
}).superRefine((val, ctx) => {
  if (val.closesAt <= val.opensAt) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Poll closesAt must be after opensAt." });
  }
});

export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
  p256dh: z.string().min(1).max(256),
  auth: z.string().min(1).max(256),
  userAgent: z.string().max(500).optional(),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
});

export function normaliseIndianPhone(value: string) {
  const compact = value.replace(/[\s()-]/g, "");
  const phone = /^\d{10}$/.test(compact) ? `+91${compact}` : compact;
  if (!/^\+91[6-9]\d{9}$/.test(phone)) throw new Error("Invalid phone number.");
  return phone;
}

