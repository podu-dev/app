import { getPublicPod, type PublicPod } from './queries';
import { checkName, type Deps, type NameCheck } from './service';

/** What a lookup found: the pod's public record, or what the name checker says when nobody has it. */
export type Found = { pod: PublicPod } | { check: NameCheck };

/**
 * The pod's public record, or, when nobody has it (or it is being deleted), what the name checker says. `name` is
 * already normalised (src/content/site/lookup/lookup-name.ts). Used by GET /api/lookup (the public site's Look up).
 */
export async function lookupPod(deps: Deps, name: string): Promise<Found> {
  const pod = await getPublicPod(deps, name);
  return pod ? { pod } : { check: await checkName(deps, name) };
}
