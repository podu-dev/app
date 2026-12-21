import { LoadingState } from '@/components/ui/states';
import { Page, PageHead } from '@/components/ui/page';

/**
 * Shown while My Pods loads: the page's shape, no data. It sits in the (list)
 * route group so it covers /pods only: a loading boundary above /pods/<name> would stream a 200 before the page's
 * notFound() or lower-case 308 could set the status.
 */
export default function Loading() {
  return (
    <Page>
      <PageHead title="My Pods" />
      <LoadingState label="Loading your pods…" />
    </Page>
  );
}
