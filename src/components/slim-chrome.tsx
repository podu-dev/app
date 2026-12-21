import { SlimHeader } from './slim-header';

/**
 * The signed-out chrome (report, the 404, a dashboard page before its redirect): the slim header, then the page in
 * main#main (the skip link's target). Sign-in has its own split layout instead.
 */
export function SlimChrome({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <>
      <SlimHeader action={action} />
      <main id="main">{children}</main>
    </>
  );
}
