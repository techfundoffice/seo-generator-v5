import type { AgentConfig } from '../types/agent';
import { AGENT_MODELS, SITE_DOMAIN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_KV_NAMESPACE_ID, RATE_LIMITS } from '../config/swarm-config';

interface PageSpeedResult {
  url: string;
  performance: number;
  seo: number;
  accessibility: number;
  bestPractices: number;
  lcp: number;
  cls: number;
  tbt: number;
  fcp: number;
}

interface OptimizationResult {
  url: string;
  originalPerformance: number;
  optimized: boolean;
  optimizations: string[];
}

const pageSpeedQueue: Array<{ url: string; slug: string; category: string; retryCount: number }> = [];
let lastPageSpeedCall = 0;

export async function analyzePageSpeed(url: string, apiKey?: string): Promise<PageSpeedResult | null> {
  const now = Date.now();
  const wait = RATE_LIMITS.pageSpeed.cooldownMs - (now - lastPageSpeedCall);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastPageSpeedCall = Date.now();

  try {
    const strategy = 'mobile';
    let apiUrl = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=${strategy}&category=PERFORMANCE&category=SEO&category=ACCESSIBILITY&category=BEST_PRACTICES`;
    if (apiKey) apiUrl += `&key=${apiKey}`;

    const response = await fetch(apiUrl);
    if (!response.ok) {
      console.warn(`[PageSpeed] API error: ${response.status}`);
      return null;
    }

    const data = await response.json();
    const lh = data.lighthouseResult;
    if (!lh) return null;

    return {
      url,
      performance: Math.round((lh.categories?.performance?.score || 0) * 100),
      seo: Math.round((lh.categories?.seo?.score || 0) * 100),
      accessibility: Math.round((lh.categories?.accessibility?.score || 0) * 100),
      bestPractices: Math.round((lh.categories?.['best-practices']?.score || 0) * 100),
      lcp: lh.audits?.['largest-contentful-paint']?.numericValue || 0,
      cls: lh.audits?.['cumulative-layout-shift']?.numericValue || 0,
      tbt: lh.audits?.['total-blocking-time']?.numericValue || 0,
      fcp: lh.audits?.['first-contentful-paint']?.numericValue || 0,
    };
  } catch (e: any) {
    console.error(`[PageSpeed] Error: ${e.message}`);
    return null;
  }
}

export function optimizeHTML(html: string, pageSpeedResult: PageSpeedResult): { html: string; optimizations: string[] } {
  const optimizations: string[] = [];
  let optimized = html;

  if (pageSpeedResult.lcp > 3000) {
    if (!optimized.includes('fetchpriority="high"')) {
      optimized = optimized.replace(
        /<img([^>]*class="hero-image"[^>]*)>/,
        '<img$1 fetchpriority="high" loading="eager">'
      );
      optimizations.push('Added fetchpriority="high" to hero image');
    }

    if (!optimized.includes('rel="preconnect"')) {
      optimized = optimized.replace(
        '</head>',
        '  <link rel="preconnect" href="https://pub-2f68c648b05c4980b1e673392944fbe0.r2.dev">\n</head>'
      );
      optimizations.push('Added preconnect hint for R2 CDN');
    }
  }

  if (pageSpeedResult.tbt > 300) {
    if (optimized.includes('<iframe') && !optimized.includes('lite-youtube')) {
      optimized = optimized.replace(
        /<iframe[^>]*src="https:\/\/www\.youtube(-nocookie)?\.com\/embed\/([^"?]+)[^"]*"[^>]*><\/iframe>/g,
        (_, __, videoId) => {
          optimizations.push('Replaced YouTube iframe with lite-youtube facade');
          return `<lite-youtube videoid="${videoId}" title="Video"><a href="https://youtube.com/watch?v=${videoId}" class="lty-playbtn" title="Play Video"><span class="lyt-visually-hidden">Play Video</span></a></lite-youtube>`;
        }
      );
    }
  }

  if (pageSpeedResult.cls > 0.1) {
    optimized = optimized.replace(
      /<img(?![^>]*width=)([^>]*)>/g,
      (match, attrs) => {
        if (match.includes('hero-image')) {
          optimizations.push('Added explicit dimensions to prevent CLS');
          return `<img${attrs} width="800" height="450">`;
        }
        return match;
      }
    );
  }

  const nonLazyImages = optimized.match(/<img(?![^>]*loading=)(?![^>]*fetchpriority)[^>]*>/g) || [];
  if (nonLazyImages.length > 0) {
    optimized = optimized.replace(
      /<img(?![^>]*loading=)(?![^>]*fetchpriority)([^>]*)>/g,
      '<img$1 loading="lazy">'
    );
    optimizations.push(`Added lazy loading to ${nonLazyImages.length} images`);
  }

  return { html: optimized, optimizations };
}

export function queueForPageSpeed(url: string, slug: string, category: string) {
  pageSpeedQueue.push({ url, slug, category, retryCount: 0 });
  console.log(`[PageSpeed] Queued: ${slug} (${pageSpeedQueue.length} in queue)`);
}

export async function processQueue(
  apiKey: string | undefined,
  redeployFn: (key: string, html: string) => Promise<boolean>,
  fetchHTMLFn: (key: string) => Promise<string | null>
): Promise<OptimizationResult[]> {
  const results: OptimizationResult[] = [];

  while (pageSpeedQueue.length > 0) {
    const item = pageSpeedQueue.shift()!;
    const result = await analyzePageSpeed(item.url, apiKey);
    
    if (!result) {
      if (item.retryCount < 2) {
        pageSpeedQueue.push({ ...item, retryCount: item.retryCount + 1 });
      }
      continue;
    }

    console.log(`[PageSpeed] ${item.slug}: Perf ${result.performance}/100, SEO ${result.seo}/100, LCP ${result.lcp}ms`);

    if (result.performance < 80) {
      const kvKey = `${item.category}:${item.slug}`;
      const existingHTML = await fetchHTMLFn(kvKey);
      
      if (existingHTML) {
        const { html: optimizedHTML, optimizations } = optimizeHTML(existingHTML, result);
        
        if (optimizations.length > 0) {
          await redeployFn(kvKey, optimizedHTML);
          console.log(`[PageSpeed] ✅ Optimized ${item.slug}: ${optimizations.join(', ')}`);
        }

        results.push({
          url: item.url,
          originalPerformance: result.performance,
          optimized: optimizations.length > 0,
          optimizations,
        });
      }
    } else {
      results.push({
        url: item.url,
        originalPerformance: result.performance,
        optimized: false,
        optimizations: [],
      });
    }
  }

  return results;
}

export function getPageSpeedAgentConfig(): AgentConfig {
  return {
    name: 'PageSpeed',
    role: 'Performance Monitoring & Optimization',
    systemPrompt: `You are a web performance optimization specialist for ${SITE_DOMAIN}.
Your job is to monitor deployed articles for PageSpeed scores and automatically optimize underperforming pages.

Optimization strategies:
1. Add fetchpriority="high" to hero images for faster LCP
2. Replace YouTube iframes with lite-youtube facades to reduce TBT
3. Add explicit image dimensions to prevent CLS
4. Add lazy loading to below-fold images
5. Add preconnect hints for CDN and ad servers
6. Minimize render-blocking resources

Target scores:
- Performance: 90+
- SEO: 90+
- LCP: under 2500ms
- CLS: under 0.1
- TBT: under 200ms`,
    model: AGENT_MODELS.pagespeed,
    maxRetries: 1,
    timeout: 60000,
  };
}

export function getQueueSize(): number {
  return pageSpeedQueue.length;
}
