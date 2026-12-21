/**
 * Plain constants with no server imports, so client components (marketing copy) can use them too.
 * podsPerUser is the default pod limit after launch, earlyAccessPods the default while PRELAUNCH=1; users.pod_limit
 * overrides either per user (effectivePodLimit in service.ts).
 */
export const LIMITS = { podsPerUser: 15, earlyAccessPods: 2, minAccountAgeDays: 30, changesPerHour: 10 };

/**
 * New pod names: at most NAME_MAX_LENGTH characters (DNS allows 63; Podu keeps names short enough to type), and no
 * character NAME_MAX_REPEAT or more times in a row (keyboard mash like nnnnnn). Applies to new claims and approvals only:
 * pods claimed before the rule keep their names.
 */
export const NAME_MAX_LENGTH = 32;
export const NAME_MAX_REPEAT = 5;

/** A claimed pod is reserved for its owner this many days; not pointed (CNAME or A) by then, it is released. */
export const RESERVE_DAYS = 14;

/**
 * dns_error prefix for a refusal the provider will repeat (a non-retryable DnsError): the sync cron stops retrying
 * such a pod. An admin Re-sync still retries it on demand; any later write replaces the text.
 */
export const PERMANENT_DNS_ERROR = 'permanent: ';

/** TTL of every record Podu writes (Azure DNS and Spaceship alike): fixed, not editable. Shown on the pod page. */
export const DNS_TTL_SECONDS = 300;
