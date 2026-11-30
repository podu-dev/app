export type PolicyBlock = string | { list: string[] };

export type PolicySection = {
  id: string;
  heading: string;
  blocks: PolicyBlock[];
};

export type PolicySlug = 'terms' | 'privacy' | 'acceptable-use' | 'abuse' | 'security';

export type Policy = {
  slug: PolicySlug;
  title: string;
  summary: string;
  updated: string;
  sections: PolicySection[];
};
