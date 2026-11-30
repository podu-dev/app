import { getPublicPod, type PublicPod } from './queries';
import { checkName, type Deps, type NameCheck } from './service';

export type Found = { pod: PublicPod } | { check: NameCheck };

export async function lookupPod(deps: Deps, name: string): Promise<Found> {
  const pod = await getPublicPod(deps, name);
  return pod ? { pod } : { check: await checkName(deps, name) };
}
