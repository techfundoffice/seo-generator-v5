import type { SwarmConfig } from '../types/agent';

export const DEFAULT_SWARM_CONFIG: SwarmConfig = {
  maxConcurrency: 5,
  retryOnFailure: true,
  timeout: 300000,
  model: 'gpt-4.1',
};

export const AGENT_MODELS = {
  scout: 'gpt-4.1',
  researcher: 'gpt-4.1',
  writer: 'gpt-4.1',
  quality: 'gpt-4.1',
  pagespeed: 'gpt-5-mini',
  linkArchitect: 'gpt-4.1',
} as const;

export const CLOUDFLARE_ACCOUNT_ID = '54c0d240866642ca1b071b83e0567e4f';
export const CLOUDFLARE_KV_NAMESPACE_ID = '530b7d1147a94367a72240a60e39a82c';
export const CLOUDFLARE_ZONE_ID = '3ad4025aeac3fd21b4453c19e1a3e0ac';
export const CLOUDFLARE_WORKER_NAME = 'catsluvus-worker';
export const SITE_DOMAIN = 'catsluvus.com';
export const AFFILIATE_TAG = 'catsluvus03-20';

export const QUALITY_GATES = {
  minSeoScore: 95,
  minPerformanceScore: 80,
  minWordCount: 1500,
  requiredElements: [
    'faq-schema',
    'article-schema',
    'breadcrumb-schema',
    'video-embed',
    'comparison-table',
    'internal-links',
    'images-with-alt'
  ]
};

export const RATE_LIMITS = {
  cloudflareAI: { maxPerMinute: 10, cooldownMs: 6000 },
  pageSpeed: { maxPerMinute: 2, cooldownMs: 30000 },
  amazonApify: { maxConcurrent: 3, cooldownMs: 5000 },
  googleAutocomplete: { maxPerMinute: 20, cooldownMs: 3000 },
};
