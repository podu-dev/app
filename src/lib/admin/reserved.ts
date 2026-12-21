import { and, asc, eq } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { nameRequests, pods, reservedNames, users } from '@/db/schema';
import { allowRefusal, buildOverrides, explainName, NAME_RE, type NameRule, type NameVerdict } from '@/lib/pods/policy';
import { MESSAGES, TECHNICAL_NAMES, type ReservedMatch, type ReservedReason } from '@/lib/pods/reserved';
import { RESERVED_LIST } from '@/lib/pods/reserved-list';
import { normName, type Deps, type SessionUser } from '@/lib/pods/service';
import { cleanText } from '@/lib/text';
import { adminAudit, clockOf, err, requiredNote, type AdminResult } from './common';

export const OVERRIDE_ACTIONS = ['add', 'allow'] as const;
export const OVERRIDE_MATCHES = ['exact', 'token', 'substring'] as const;
/** Categories an admin can give an 'add' row (stored in reserved_names.category; technical names live in code only). */
export const OVERRIDE_CATEGORIES = ['platform', 'brand', 'trust', 'country', 'offensive', 'generic'] as const;
export type OverrideCategory = (typeof OVERRIDE_CATEGORIES)[number];
export type OverrideInput = {
  name: string;
  action: (typeof OVERRIDE_ACTIONS)[number];
  /** Free text for the audit log and the table; the name policy never reads it. */
  reason: string;
  match: (typeof OVERRIDE_MATCHES)[number];
  /** 'add' only. Without it the row blocks as platform (never claimable). */
  category?: OverrideCategory;
};
export type Override = Omit<OverrideInput, 'category'> & {
  createdAt: string;
  /** 'add' rows: the stored category, or null (the policy reads it as platform). Always null for 'allow'. */
  category: ReservedReason | null;
};

const REASON_MIN = 3;
const REASON_MAX = 200;

type Row = typeof reservedNames.$inferSelect;
const toOverride = (r: Row): Override => ({
  name: r.name,
  action: r.action as Override['action'],
  reason: r.reason,
  match: r.match as Override['match'],
  createdAt: r.createdAt.toISOString(),
  category: (r.category as ReservedReason | null) ?? null,
});

/** Admin › Reserved names: the owner's overrides, by name. */
export async function listOverrides(deps: Pick<Deps, 'db'>): Promise<Override[]> {
  const rows = await deps.db.select().from(reservedNames).orderBy(asc(reservedNames.name));
  return rows.map(toOverride);
}

/**
 * Adds an override. 'allow' is refused where the policy would ignore it (technical, offensive, IDN, bad format).
 * An 'add' row stores its category in its own column and the reason as typed. The name check reads overrides through a 60 s
 * per-instance cache, so a change shows within a minute.
 */
export async function addOverride(deps: Deps, admin: SessionUser, input: OverrideInput): Promise<AdminResult> {
  const name = normName(input.name);
  if (!NAME_RE.test(name)) return err(400, MESSAGES.format);
  if (!(OVERRIDE_ACTIONS as readonly string[]).includes(input.action) || !(OVERRIDE_MATCHES as readonly string[]).includes(input.match)) {
    return err(400, 'Choose an action and a match mode from the list.');
  }
  if (input.category !== undefined && (input.action !== 'add' || !(OVERRIDE_CATEGORIES as readonly string[]).includes(input.category))) {
    return err(400, 'Choose a category from the list.');
  }
  if (input.action === 'allow') {
    const refusal = allowRefusal(name);
    if (refusal) return err(400, refusal);
  }
  const reason = cleanText(input.reason);
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return err(400, `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`);
  const row = { name, action: input.action, reason, category: input.category ?? null, match: input.match };
  const now = clockOf(deps);
  try {
    return await deps.db.transaction(async (tx): Promise<AdminResult> => {
      await tx.insert(reservedNames).values({ ...row, createdAt: now });
      await adminAudit(tx, now, admin, 'reserved_add', name, null, row);
      return { ok: true };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'reserved_names_pkey')) return err(409, 'That name already has an override.');
    throw e;
  }
}

/** Removes an override, with the admin's reason (3–500 characters); audited with the removed row and the reason. */
export async function removeOverride(deps: Deps, admin: SessionUser, rawName: string, rawNote: unknown): Promise<AdminResult> {
  const n = requiredNote(rawNote);
  if ('ok' in n) return n;
  const name = normName(rawName);
  const now = clockOf(deps);
  return deps.db.transaction(async (tx): Promise<AdminResult> => {
    const [gone] = await tx.delete(reservedNames).where(eq(reservedNames.name, name)).returning();
    if (!gone) return err(404, 'No override for that name.');
    const before = { name: gone.name, action: gone.action, reason: gone.reason, category: gone.category, match: gone.match };
    await adminAudit(tx, now, admin, 'reserved_remove', name, before, { note: n.note });
    return { ok: true };
  });
}

/** One group of the built-in list (src/lib/pods/reserved-list.ts plus TECHNICAL_NAMES), for the read-only table. */
export type CodeGroup = { category: ReservedReason; requestOnly: boolean; names: string[] };

const GROUP_ORDER: readonly ReservedReason[] = ['technical', 'platform', 'trust', 'brand', 'country', 'generic'];

/** The code list grouped by category, names sorted. Built once: the list only changes with a deploy. */
export const CODE_GROUPS: readonly CodeGroup[] = (() => {
  const by = new Map<ReservedReason, Set<string>>(GROUP_ORDER.map((r) => [r, new Set<string>()]));
  for (const n of TECHNICAL_NAMES) by.get('technical')!.add(n);
  // TECHNICAL_NAMES win over the list (classifyName checks them first), so a name shows once.
  for (const e of RESERVED_LIST) if (!TECHNICAL_NAMES.has(e.name)) by.get(e.reason)?.add(e.name);
  return GROUP_ORDER.map((category) => ({ category, requestOnly: category === 'generic', names: [...by.get(category)!].sort() }));
})();

export type NameCheck = {
  name: string;
  verdict: NameVerdict;
  rule: NameRule;
  entry?: { reason: ReservedReason; match: ReservedMatch; source: 'code' | 'override' };
  /** The owner's override row for exactly this name, if any. */
  override: Override | null;
  /** A pod with this name now, and its owner. */
  pod: { owner: string; status: string } | null;
  /** An open name request for it. */
  openRequest: boolean;
};

/** Why a name is or isn't claimable now, with the owner's current overrides (the claim page uses the same policy). */
export async function checkReservedName(deps: Pick<Deps, 'db'>, raw: string): Promise<NameCheck> {
  const name = normName(raw).slice(0, 100);
  const rows = await deps.db.select().from(reservedNames);
  const why = explainName(name, buildOverrides(rows));
  const own = rows.find((r) => r.name === name);
  const valid = NAME_RE.test(name);
  const [pod] = valid
    ? await deps.db.select({ owner: users.login, status: pods.status }).from(pods).innerJoin(users, eq(users.id, pods.userId)).where(eq(pods.name, name))
    : [];
  const [req] = valid ? await deps.db.select({ id: nameRequests.id }).from(nameRequests).where(and(eq(nameRequests.name, name), eq(nameRequests.status, 'open'))) : [];
  return {
    name,
    verdict: why.verdict,
    rule: why.rule,
    entry: why.entry,
    override: own ? toOverride(own) : null,
    pod: pod ?? null,
    openRequest: !!req,
  };
}
