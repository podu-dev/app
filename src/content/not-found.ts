/**
 * The words of the static site's 404 page, exported by `npm run site:content`. The dashboard has its own 404
 * (src/app/not-found.tsx), which never links to the public site.
 */
export const NOT_FOUND = {
  /** The page title (the browser tab). */
  title: 'Page not found',
  heading: 'This page could not be found.',
  text: 'Check the address, or look up a pod by its name.',
  lookup: { text: 'Look up a pod', href: '/lookup' },
  home: { text: 'Podu home', href: '/' },
} as const;
