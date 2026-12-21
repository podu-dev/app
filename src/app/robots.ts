import type { MetadataRoute } from 'next';

/** This app is the signed-in dashboard: nothing on it is for crawlers (the public site has its own robots.txt). */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', disallow: '/' } };
}
