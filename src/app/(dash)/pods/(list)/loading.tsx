import { LoadingState } from '@/components/ui/states';
import { Page, PageHead } from '@/components/ui/page';

export default function Loading() {
  return (
    <Page>
      <PageHead title="My Pods" />
      <LoadingState label="Loading your pods…" />
    </Page>
  );
}
