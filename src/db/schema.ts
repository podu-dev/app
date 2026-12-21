import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, check, foreignKey, index, integer, jsonb, pgSequence, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { MxEntry, PodRecords } from '@/lib/pods/records';

/** pods.last_scan as the scan cron writes it. safe_browsing = Google matched (true = flagged). */
export type LastScan = { at: string; safe_browsing: boolean; resolves: boolean; reaches?: boolean };

/**
 * pods.ai_check as the scan writes it during a pod's first week: what the AI page check thought of the pod's public
 * page. Only flags for admin review. `flaggedAt` = when the admin was first alerted for the current flag (carried while
 * the verdict stays flagged, dropped when it is clean); `url` = the page that was read.
 */
export type AiCheck = {
  at: string;
  verdict: 'phishing' | 'suspicious' | 'clean' | 'unreadable';
  reason: string;
  brand?: string;
  url: string;
  flaggedAt?: string;
};

const ts = (name: string) => timestamp(name, { withTimezone: true });

const POD_NAME_RE = sql.raw(`'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$'`);

/**
 * Ids for users whose first sign-in was not through GitHub. It starts at 10^15, far above GitHub's numeric ids, below
 * Number.MAX_SAFE_INTEGER and within the 16 digits a route id may have, so the two kinds of id can never collide.
 */
export const USER_LOCAL_ID_START = 1_000_000_000_000_000;
export const usersLocalIdSeq = pgSequence('users_local_id_seq', {
  startWith: USER_LOCAL_ID_START,
  minValue: USER_LOCAL_ID_START,
  maxValue: Number.MAX_SAFE_INTEGER,
});

export const users = pgTable(
  'users',
  {
    // The GitHub numeric id for users created through GitHub; a value from users_local_id_seq (>= 10^15) for others.
    id: bigint('id', { mode: 'number' }).primaryKey(),
    login: text('login').notNull(),
    email: text('email'), // primary verified email, for notices
    // True only when sign-in wrote `email` from a provider-verified address. Emails stored before migration 0014 (by the
    // GitHub-only sign-in, which did not check verification) stay false until the user's first GitHub account signs in
    // again. Linking another sign-in account by email only ever matches rows where this is true.
    emailVerified: boolean('email_verified').notNull().default(false),
    ghCreatedAt: ts('gh_created_at').notNull(), // creation date of the provider account that made this user (30-day rule)
    // Unused: never read and never written. Admin rights live in the admins table only. Kept until a later drop.
    isAdmin: boolean('is_admin').notNull().default(false),
    bannedAt: ts('banned_at'),
    banReason: text('ban_reason'),
    podLimit: integer('pod_limit'), // personal pod limit set by the owner; null = the default (LIMITS.podsPerUser)
    podLimitReason: text('pod_limit_reason'),
    lastLoginAt: ts('last_login_at'), // retention: users with no pods are pruned 12 months after this
    notifyHealth: boolean('notify_health').notNull().default(true), // health alert mails (reminders and decisions always go)
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('users_pod_limit_check', sql`${t.podLimit} between 0 and 100`),
    check('users_pod_limit_reason_check', sql`${t.podLimit} is null or ${t.podLimitReason} is not null`),
    // One Podu account per verified email: no two users may hold the same plain-ASCII verified email (ASCII case folded,
    // as sign-in links them). Unverified legacy emails and non-ASCII emails, which never link, are left out.
    uniqueIndex('users_verified_email_uniq')
      .on(sql`translate(${t.email}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`)
      .where(sql`${t.emailVerified} and ${t.email} ~ '^[!-?A-~]*@[!-?A-~]*$'`),
  ],
);

// One row per sign-in account (GitHub, GitLab, later Google) linked to a Podu user. A user may have several; an account
// belongs to exactly one user. Every existing user got its GitHub row when this table was made.
export const providerAccounts = pgTable(
  'provider_accounts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: ['github', 'gitlab', 'google'] }).notNull(),
    providerAccountId: text('provider_account_id').notNull(), // the provider's numeric account id, as text
    login: text('login').notNull(), // the username at that provider
    accountCreatedAt: ts('account_created_at').notNull(), // when the provider account was made (30-day rule)
    createdAt: ts('created_at').notNull().defaultNow(),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [
    check('provider_accounts_provider_check', sql`${t.provider} in ('github','gitlab','google')`),
    check('provider_accounts_provider_account_id_check', sql`${t.providerAccountId} ~ '^[0-9]{1,32}$'`),
    uniqueIndex('provider_accounts_provider_account_uq').on(t.provider, t.providerAccountId),
    index('provider_accounts_user_idx').on(t.userId),
  ],
);

// Who may open Admin: one exact sign-in account each, not a Podu user (another provider linked to the same user gets
// no admin rights). The app only reads this table. A database trigger refuses every change unless the transaction
// first turns on a database setting, which only the owner does by hand. Never backed up or restored.
// Constraint names are the ones Postgres gives the unnamed constraints of the hand-written SQL.
export const admins = pgTable(
  'admins',
  {
    provider: text('provider', { enum: ['github', 'gitlab', 'google'] }).notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    note: text('note').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'admins_pkey', columns: [t.provider, t.providerAccountId] }),
    foreignKey({ name: 'admins_user_id_fkey', columns: [t.userId], foreignColumns: [users.id] }).onDelete('restrict'),
    check('admins_provider_check', sql`${t.provider} in ('github', 'gitlab', 'google')`),
    check('admins_provider_account_id_check', sql`${t.providerAccountId} ~ '^[0-9]{1,32}$'`),
    check('admins_note_check', sql`length(${t.note}) between 1 and 500`),
  ],
);

// Server-side admin sessions: the sha-256 (hex) of a random cookie token, for one admins account. Deleting the admins
// row ends its sessions (cascade). Never backed up or restored.
export const adminSessions = pgTable(
  'admin_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    check('admin_sessions_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    foreignKey({
      name: 'admin_sessions_provider_provider_account_id_fkey',
      columns: [t.provider, t.providerAccountId],
      foreignColumns: [admins.provider, admins.providerAccountId],
    }).onDelete('cascade'),
    index('admin_sessions_account_idx').on(t.provider, t.providerAccountId),
    index('admin_sessions_expires_idx').on(t.expiresAt),
  ],
);

export const pods = pgTable(
  'pods',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull().unique(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id),
    // Host values: TARGET_HOST_IDS in src/lib/pods/records.ts, or ns (only after approval). Null = not pointed yet (reserved).
    host: text('host'),
    description: text('description'),
    records: jsonb('records').$type<PodRecords>().notNull(),
    // reserved (claimed, not pointed yet) | pending | active | broken | suspended (admin takedown) | deleting (owner delete waiting on DNS)
    status: text('status').notNull().default('pending'),
    dnsSyncedAt: ts('dns_synced_at'),
    dnsError: text('dns_error'),
    brokenSince: ts('broken_since'), // set by the weekly scan
    unresolvedSince: ts('unresolved_since'), // first scan where the name did not resolve (dangling after 14 days)
    inactiveWarnedAt: ts('inactive_warned_at'), // inactive warning sent; released 14 days later if still failing
    lastScan: jsonb('last_scan').$type<LastScan>(), // written by the scan cron
    // The 14-day pointing clock (RESERVE_DAYS): set on claim, cleared when the pod is first pointed (CNAME or A).
    reservedUntil: ts('reserved_until'),
    reminder7At: ts('reminder7_at'), // "7 days left" reminder sent (idempotent)
    reminder1At: ts('reminder1_at'), // "1 day left" reminder sent (idempotent)
    pointedAt: ts('pointed_at'), // first time the pod was pointed (CNAME or A)
    retargetedAt: ts('retargeted_at'), // last owner edit that changed the @ CNAME or A values of a pointed pod
    aiCheck: jsonb('ai_check').$type<AiCheck>(), // written by the scan during the pod's first week
    // Bumped by every pointing write (an owner's edit or an automatic IP update). A write whose DNS change is refused
    // restores the old records only while this is still its own number, so a later save is never undone, even one
    // that saved the same records.
    pointSeq: integer('point_seq').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('pods_name_check', sql`${t.name} ~ ${POD_NAME_RE}`),
    check('pods_status_check', sql`${t.status} in ('reserved','pending','active','broken','suspended','deleting')`),
    // Only a pod that was never pointed has no host: reserved, or taken down / being released while reserved.
    check('pods_host_check', sql`${t.host} is not null or ${t.status} in ('reserved','suspended','deleting')`),
    check('pods_reserved_until_check', sql`${t.status} <> 'reserved' or ${t.reservedUntil} is not null`),
    index('pods_user_idx').on(t.userId),
    index('pods_status_idx').on(t.status),
    index('pods_reserved_until_idx').on(t.reservedUntil).where(sql`${t.status} = 'reserved'`),
  ],
);

// Automatic IP updates (routers, scripts): at most one token per pod, kept only as its SHA-256 hex digest. The token
// moves only that pod's single A record. Deleted with the pod (cascade) and whenever the pod stops being a single-A pod
// (CNAME, two addresses, nameservers, takedown, release). Never backed up: after a restore the owner makes a new one.
export const podDdnsTokens = pgTable(
  'pod_ddns_tokens',
  {
    podId: bigint('pod_id', { mode: 'number' }).primaryKey().references(() => pods.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'), // last accepted call (good or nochg)
    lastIpChangeAt: ts('last_ip_change_at'), // last call that changed the address (at most one per 5 minutes)
  },
  (t) => [check('pod_ddns_tokens_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`)],
);

export const nsRequests = pgTable(
  'ns_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    nameservers: text('nameservers').array().notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('ns_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('ns_requests_one_open').on(t.podId).where(sql`${t.status} = 'open'`),
  ],
);

// Email (MX) records are on request only: the owner of an A-record pod asks, an admin checks by hand.
// Approval writes the stored mail servers next to the pod's A records; removal needs no request.
export const mxRequests = pgTable(
  'mx_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    mailServers: jsonb('mail_servers').$type<MxEntry[]>().notNull(), // canonical hosts, validated like pod MX records
    provider: text('provider').notNull(), // the mail service the owner named, as free text
    reason: text('reason').notNull(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('mx_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('mx_requests_one_open').on(t.podId).where(sql`${t.status} = 'open'`),
  ],
);

// Requests for names whose check says `request`: name and reason only. Approval creates a reserved pod for the requester.
// host and records are null for every request since the reserved lifecycle (migration 0008); older rows may hold a target.
export const nameRequests = pgTable(
  'name_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    host: text('host'),
    records: jsonb('records').$type<PodRecords>(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('name_requests_name_check', sql`${t.name} ~ ${POD_NAME_RE}`),
    check('name_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('name_requests_one_open').on(t.name).where(sql`${t.status} = 'open'`),
    index('name_requests_user_idx').on(t.userId),
  ],
);

// DNS write journal: the only proof that Podu wrote a record (Spaceship has no tags).
// No foreign key on pod_id on purpose: a journal row must outlive its pod row until the record is gone.
export const dnsRecords = pgTable(
  'dns_records',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    name: text('name').notNull(), // relative name, lower case
    value: text('value').notNull(), // canonical value; TXT keeps its case
    writtenAt: ts('written_at').notNull().defaultNow(),
  },
  (t) => [
    check('dns_records_type_check', sql`${t.type} in ('CNAME','A','MX','TXT','NS')`),
    uniqueIndex('dns_records_rec_uq').on(t.type, t.name, t.value),
    index('dns_records_pod_idx').on(t.podId),
  ],
);

// Values Podu publishes in a shared verification TXT set at the zone parent (`_vercel.podu.dev`), one row per value.
// The database is the source of truth: the whole set is rewritten from the live rows (src/lib/pods/shared-txt.ts).
// A value is stored lower case and always names the owning pod (or a name under it); it is public in DNS anyway.
export const sharedTxt = pgTable(
  'shared_txt',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    label: text('label').notNull(), // relative name of the shared set, e.g. `_vercel`
    value: text('value').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('shared_txt_label_value_uq').on(t.label, t.value),
    index('shared_txt_label_idx').on(t.label),
    index('shared_txt_pod_idx').on(t.podId),
  ],
);

// One row per shared verification set: a lease so only one writer rewrites the set at a time without holding a
// database connection across DNS calls, and a version every change bumps (with the row change) so a writer that
// finishes on an older version writes again, and the sync cron picks up what was left (version > applied_version).
export const sharedTxtSync = pgTable('shared_txt_sync', {
  label: text('label').primaryKey(),
  version: integer('version').notNull().default(0),
  appliedVersion: integer('applied_version').notNull().default(0),
  leaseUntil: ts('lease_until'),
  leaseOwner: text('lease_owner'),
  alertedAt: ts('alerted_at'), // last admin mail about a permanent refusal (at most one per day)
});

// Fixed-window throttles; `key` is an HMAC of the IP (or a fixed key such as 'global'), never a raw IP.
export const rateLimits = pgTable(
  'rate_limits',
  {
    bucket: text('bucket').notNull(),
    key: text('key').notNull(),
    windowStart: ts('window_start').notNull(),
    hits: integer('hits').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.key, t.windowStart] })],
);

// Owner overrides on top of the code list in src/lib/pods/reserved-list.ts.
// add = an extra reserved name; allow = lifts a code-list block for that name (never technical names or offensive words).
export const reservedNames = pgTable(
  'reserved_names',
  {
    name: text('name').primaryKey(),
    action: text('action').notNull().default('add'),
    reason: text('reason').notNull(),
    // How look-alike checks use the name: exact = whole name; token = also any hyphen token; substring = anywhere.
    match: text('match').notNull().default('token'),
    // 'add' rows: the name policy's category (src/lib/pods/reserved.ts REASONS). Null on 'allow' rows, and on an 'add'
    // row it reads as platform (never claimable). The reason is free text the policy never reads (migration 0010).
    category: text('category'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('reserved_names_action_check', sql`${t.action} in ('add','allow')`),
    check('reserved_names_match_check', sql`${t.match} in ('exact','token','substring')`),
    check(
      'reserved_names_category_check',
      sql`${t.category} is null or (${t.action} = 'add' and ${t.category} in ('platform','technical','trust','brand','country','offensive','generic'))`,
    ),
  ],
);

export const abuseReports = pgTable(
  'abuse_reports',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podName: text('pod_name').notNull(),
    reason: text('reason').notNull(), // phishing | malware | impersonation | spam | other
    details: text('details').notNull(),
    reporterEmail: text('reporter_email'),
    status: text('status', { enum: ['open', 'actioned', 'dismissed'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    check('abuse_reports_status_check', sql`${t.status} in ('open','actioned','dismissed')`),
    index('abuse_reports_resolved_idx').on(t.resolvedAt),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    // GitHub user id of the acting user; null for system rows and rows written before migration 0003.
    // Rate limits count by this id (a login rename must not reset them); actor stays for display.
    userId: bigint('user_id', { mode: 'number' }),
    actor: text('actor').notNull(), // '@login' or 'system'
    action: text('action').notNull(), // claim | update | delete | takedown | ban | sync | scan
    podName: text('pod_name'),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_pod_idx').on(t.podName, t.createdAt.desc()),
    index('audit_user_idx').on(t.userId, t.createdAt),
    index('audit_created_idx').on(t.createdAt),
  ],
);

// The one delegated Microsoft Graph sign-in that sends Podu's mail (Admin › Email). A single row (id = 1).
// Tokens are AES-256-GCM sealed with MAIL_TOKEN_KEY (src/lib/mail/token-crypto.ts), never plain. Not in the off-site
// backup: tokens never leave the primary database. connected_by has no foreign key, so deleting an account never touches it.
// version is bumped by every token or status write (compare-and-swap); updated_at only by connect and disconnect (the
// callback's replay check), never by a needs-reconnect change, a token refresh or a send result.
export const mailConnection = pgTable(
  'mail_connection',
  {
    id: smallint('id').primaryKey().default(1),
    mailbox: text('mailbox').notNull(),
    status: text('status', { enum: ['connected', 'needs_reconnect', 'disconnected'] }).notNull(),
    refreshTokenEnc: text('refresh_token_enc'),
    accessTokenEnc: text('access_token_enc'),
    accessExpiresAt: ts('access_expires_at'),
    connectedAt: ts('connected_at'),
    connectedBy: bigint('connected_by', { mode: 'number' }), // GitHub id of the admin who connected
    lastOkAt: ts('last_ok_at'),
    lastErrorAt: ts('last_error_at'),
    lastErrorCode: text('last_error_code'),
    // The permissions Microsoft granted at sign-in or the latest refresh (sanitised `scope`); null = the mail ones only.
    grantedScopes: text('granted_scopes'),
    version: integer('version').notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('mail_connection_id_check', sql`${t.id} = 1`),
    check('mail_connection_status_check', sql`${t.status} in ('connected','needs_reconnect','disconnected')`),
  ],
);

// Delivery of abuse reports and admin decisions to Podu Desk (signed server-to-server calls).
// One row per report and kind; `body` is the exact JSON object sent. No foreign key on report_id on purpose: a closed
// report may be pruned while its row is still waiting or kept for its 30 days. Not in the off-site backup (reports are not).
export const deskOutbox = pgTable(
  'desk_outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    reportId: bigint('report_id', { mode: 'number' }).notNull(),
    kind: text('kind', { enum: ['report', 'status'] }).notNull(),
    body: jsonb('body').$type<Record<string, unknown>>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    firstAttemptAt: ts('first_attempt_at'), // first real delivery try (the 3-day give-up counts from here, not from queueing)
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
    gaveUpAt: ts('gave_up_at'),
    lastError: text('last_error'), // a short code only: http_503, timeout, network, not_configured
    alertedAt: ts('alerted_at'), // last admin alert for a refused signature (at most one per day across rows)
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('desk_outbox_kind_check', sql`${t.kind} in ('report','status')`),
    uniqueIndex('desk_outbox_report_kind_uq').on(t.reportId, t.kind),
    index('desk_outbox_due_idx').on(t.nextAttemptAt).where(sql`${t.sentAt} is null and ${t.gaveUpAt} is null`),
  ],
);

// Last run of each cron job (Admin system health), written by cronRoute. Counts only in last_summary.
export const cronRuns = pgTable('cron_runs', {
  job: text('job').primaryKey(),
  lastStartedAt: ts('last_started_at'),
  lastOkAt: ts('last_ok_at'),
  lastErrorAt: ts('last_error_at'),
  lastError: text('last_error'),
  lastSummary: jsonb('last_summary'),
});

// Takedowns and releases per month (UTC, YYYY-MM), action and reason code: counts only. Prune folds the takedown and
// release audit rows it deletes into this table in the same transaction, so every event is counted exactly once (in the
// audit log while it lasts, here after). The public totals are this table plus the live audit rows.
export const transparencyCounts = pgTable(
  'transparency_counts',
  {
    month: text('month').notNull(),
    action: text('action', { enum: ['takedown', 'release'] }).notNull(),
    reason: text('reason').notNull(),
    count: integer('count').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.month, t.action, t.reason] }),
    check('transparency_counts_action_check', sql`${t.action} in ('takedown','release')`),
    check('transparency_counts_count_check', sql`${t.count} > 0`),
    check('transparency_counts_month_check', sql`${t.month} ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
);

// Admin-written notices: a thin bar on every page or a popup, on dash, www or both. Text only (rendered as text, never
// as HTML). The checks mirror the admin form's rules in src/lib/announcements/rules.ts. Pages read the enabled rows
// through a short cache; at most one bar and one popup show, the newest of each.
export const announcements = pgTable(
  'announcements',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind', { enum: ['bar', 'popup'] }).notNull(),
    tone: text('tone', { enum: ['info', 'warning'] }).notNull().default('info'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    linkText: text('link_text'),
    linkUrl: text('link_url'),
    where: text('where', { enum: ['dash', 'www', 'both'] }).notNull().default('both'),
    audience: text('audience', { enum: ['everyone', 'signed_in', 'admins'] }).notNull().default('everyone'),
    enabled: boolean('enabled').notNull().default(false),
    startsAt: ts('starts_at'),
    endsAt: ts('ends_at'),
    // Popups only (always false for a bar): once closed, the popup stays closed in that browser until it is edited.
    showOnce: boolean('show_once').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
    // Changes only when the message itself changes (not on/off), so an edited popup shows once more.
    updatedAt: ts('updated_at').notNull().defaultNow(),
    createdBy: text('created_by'), // GitHub login of the admin, or 'system'
    updatedBy: text('updated_by'),
  },
  (t) => [
    check('announcements_kind_check', sql`${t.kind} in ('bar','popup')`),
    check('announcements_tone_check', sql`${t.tone} in ('info','warning')`),
    check('announcements_where_check', sql`${t.where} in ('dash','www','both')`),
    check('announcements_audience_check', sql`${t.audience} in ('everyone','signed_in','admins')`),
    check('announcements_title_check', sql`char_length(${t.title}) between 1 and 80`),
    check('announcements_body_check', sql`char_length(${t.body}) <= 300`),
    check('announcements_link_text_check', sql`${t.linkText} is null or char_length(${t.linkText}) between 1 and 60`),
    check('announcements_link_url_check', sql`${t.linkUrl} is null or (${t.linkUrl} like 'https://%' and char_length(${t.linkUrl}) <= 500)`),
    check('announcements_link_pair_check', sql`(${t.linkText} is null) = (${t.linkUrl} is null)`),
    check('announcements_dates_check', sql`${t.startsAt} is null or ${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

// AI page check spend per calendar month (UTC, YYYY-MM): one row per month, added to atomically after each call. The
// monthly cap is read from here. Counts and money only; pruned after 13 months.
export const aiUsage = pgTable(
  'ai_usage',
  {
    month: text('month').primaryKey(),
    calls: integer('calls').notNull().default(0),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('ai_usage_month_check', sql`${t.month} ~ '^[0-9]{4}-[0-9]{2}$'`)],
);
