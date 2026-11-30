import { SlimHeader } from './slim-header';

export function SlimChrome({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <>
      <SlimHeader action={action} />
      <main id="main">{children}</main>
    </>
  );
}
