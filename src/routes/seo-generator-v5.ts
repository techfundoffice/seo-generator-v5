import { Router, Request, Response } from 'express';
import { getOrchestrator, getEventLog } from '../services/swarm-orchestrator';
import { discoverNiches, expandKeywords, buildKeywordTasks, getScoutAgentConfig } from '../agents/scout-agent';
import { researchKeyword, researchBatch, getResearchAgentConfig } from '../agents/research-agent';
import { generateArticle, generateBatch, getContentAgentConfig } from '../agents/content-agent';
import { auditArticle, getQualityAgentConfig } from '../agents/quality-agent';
import { analyzePageSpeed, optimizeHTML, queueForPageSpeed, processQueue, getPageSpeedAgentConfig, getQueueSize } from '../agents/pagespeed-agent';
import { registerArticle, findLinkOpportunities, getGraphStats, getLinkArchitectAgentConfig, injectLinks } from '../agents/link-architect-agent';
import { generateWithCloudflareAI, isCloudflareAIConfigured } from '../services/cloudflare-ai-client';
import { generateArticleImages, getImageQuotaStatus } from '../services/cloudflare-image-gen';
import { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_KV_NAMESPACE_ID, SITE_DOMAIN, AFFILIATE_TAG, QUALITY_GATES, RATE_LIMITS } from '../config/swarm-config';
import type { KeywordTask, ArticleResult, SwarmStatus } from '../types/agent';

const router = Router();

let swarmRunning = false;
let swarmStartedAt: string | null = null;
let totalArticlesGenerated = 0;
let totalSeoScoreSum = 0;
let currentCategory: string | null = null;
let completedCategories: string[] = [];

const secrets = new Map<string, string>();

function loadSecrets() {
  const envKeys = [
    'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_EMAIL', 'CLOUDFLARE_GLOBAL_API_KEY',
    'GOOGLE_API_KEY', 'GOOGLE_CSE_ID', 'APIFY_TOKEN',
    'AMAZON_ACCESS_KEY', 'AMAZON_SECRET_KEY', 'AMAZON_PARTNER_TAG',
    'PAGESPEED_API_KEY',
  ];
  for (const key of envKeys) {
    const val = process.env[key];
    if (val) secrets.set(key, val);
  }
}
loadSecrets();

async function cloudflareAIWrapper(prompt: string, systemPrompt: string): Promise<string> {
  const result = await generateWithCloudflareAI(prompt, { systemPrompt });
  return typeof result === 'string' ? result : JSON.stringify(result);
}

async function generateImagesWrapper(keyword: string, category: string, slug: string): Promise<Array<{ url: string; alt: string }>> {
  try {
    const images = await generateArticleImages(keyword, category, slug, 2);
    return images.map((img: any) => ({
      url: img.url || img.r2Url || '',
      alt: img.alt || `${keyword} - expert guide image`,
    }));
  } catch (e: any) {
    console.warn(`[V5] Image generation failed: ${e.message}`);
    return [];
  }
}

async function fetchAmazonProductsWrapper(keyword: string): Promise<Array<{ asin: string; title: string; price: string; url: string }>> {
  try {
    const { fetchAmazonProductsForKeyword } = await import('../services/amazon-products');
    const products = await fetchAmazonProductsForKeyword(keyword);
    return (products || []).map((p: any) => ({
      asin: p.asin || '',
      title: p.title || '',
      price: p.price?.toString() || '0',
      url: `https://www.amazon.com/dp/${p.asin}?tag=${AFFILIATE_TAG}`,
    }));
  } catch {
    return [];
  }
}

async function findVideoWrapper(keyword: string, category: string): Promise<{ id: string; title: string; channel: string } | null> {
  try {
    const searchQuery = encodeURIComponent(keyword);
    const response = await fetch(`https://www.youtube.com/results?search_query=${searchQuery}&sp=EgIQAQ%253D%253D`);
    if (!response.ok) return null;
    const html = await response.text();
    const match = html.match(/"videoId":"([^"]+)".*?"title":\{"runs":\[\{"text":"([^"]+)"\}\].*?"ownerText":\{"runs":\[\{"text":"([^"]+)"\}\]/);
    if (match) return { id: match[1], title: match[2], channel: match[3] };
    const idMatch = html.match(/"videoId":"([^"]+)"/);
    if (idMatch) return { id: idMatch[1], title: keyword, channel: 'YouTube' };
    return null;
  } catch {
    return null;
  }
}

async function deployToKVWrapper(key: string, html: string): Promise<boolean> {
  const cfApiToken = secrets.get('CLOUDFLARE_API_TOKEN') || process.env.CLOUDFLARE_API_TOKEN;
  if (!cfApiToken) return false;
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${CLOUDFLARE_KV_NAMESPACE_ID}/values/${key}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Authorization': `Bearer ${cfApiToken}`, 'Content-Type': 'text/html' },
      body: html,
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function fetchFromKVWrapper(key: string): Promise<string | null> {
  const cfApiToken = secrets.get('CLOUDFLARE_API_TOKEN') || process.env.CLOUDFLARE_API_TOKEN;
  if (!cfApiToken) return null;
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${CLOUDFLARE_KV_NAMESPACE_ID}/values/${key}`;
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${cfApiToken}` },
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function fetchExistingArticlesWrapper(category: string): Promise<string[]> {
  const cfApiToken = secrets.get('CLOUDFLARE_API_TOKEN') || process.env.CLOUDFLARE_API_TOKEN;
  if (!cfApiToken) return [];
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${CLOUDFLARE_KV_NAMESPACE_ID}/keys?prefix=${category}:`;
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${cfApiToken}` },
    });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.result || []).map((k: any) => k.name.replace(`${category}:`, ''));
  } catch {
    return [];
  }
}

async function fetchCrossCategoryArticlesWrapper(): Promise<Array<{ slug: string; category: string; title: string }>> {
  const cfApiToken = secrets.get('CLOUDFLARE_API_TOKEN') || process.env.CLOUDFLARE_API_TOKEN;
  if (!cfApiToken) return [];
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${CLOUDFLARE_KV_NAMESPACE_ID}/keys?limit=100`;
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${cfApiToken}` },
    });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.result || [])
      .filter((k: any) => k.name.includes(':') && !k.name.includes('research-output') && !k.name.includes('sitemap'))
      .map((k: any) => {
        const [category, slug] = k.name.split(':');
        return { slug, category, title: slug.replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) };
      })
      .slice(0, 30);
  } catch {
    return [];
  }
}

const services = {
  cloudflareAI: cloudflareAIWrapper,
  generateImages: generateImagesWrapper,
  fetchAmazonProducts: fetchAmazonProductsWrapper,
  findVideo: findVideoWrapper,
  deployToKV: deployToKVWrapper,
  fetchExistingArticles: fetchExistingArticlesWrapper,
  fetchCrossCategoryArticles: fetchCrossCategoryArticlesWrapper,
};

async function runSwarmPipeline() {
  if (swarmRunning) return;
  swarmRunning = true;
  swarmStartedAt = new Date().toISOString();
  
  console.log('[V5 Swarm] 🚀 Starting autonomous swarm pipeline');

  try {
    while (swarmRunning) {
      console.log('[V5 Swarm] 🔍 Scout: Discovering niches...');
      const niches = await discoverNiches(completedCategories, 1);
      
      if (niches.length === 0) {
        console.log('[V5 Swarm] No new niches found. Waiting 5 minutes...');
        await new Promise(r => setTimeout(r, 5 * 60 * 1000));
        continue;
      }

      const niche = niches[0];
      currentCategory = niche.slug;
      console.log(`[V5 Swarm] 📂 New category: "${niche.niche}" (${niche.keywords.length} keywords)`);

      const expandedKeywords = await expandKeywords(niche.niche, niche.keywords, 10);
      const allKeywords = [...new Set([...niche.keywords, ...expandedKeywords])].slice(0, 10);

      console.log(`[V5 Swarm] 🔬 Research: Analyzing ${allKeywords.length} keywords in parallel...`);
      const researchResults = await researchBatch(allKeywords);

      const existingArticles = new Set(await fetchExistingArticlesWrapper(niche.slug));
      const tasks = buildKeywordTasks({ ...niche, keywords: allKeywords }, existingArticles);

      console.log(`[V5 Swarm] ✍️ Content: Generating ${tasks.length} articles...`);
      
      const BATCH_SIZE = 3;
      for (let i = 0; i < tasks.length && swarmRunning; i += BATCH_SIZE) {
        const batch = tasks.slice(i, i + BATCH_SIZE);
        console.log(`[V5 Swarm] Batch ${Math.floor(i/BATCH_SIZE) + 1}/${Math.ceil(tasks.length/BATCH_SIZE)}: ${batch.map(t => t.keyword).join(', ')}`);
        
        const research = researchResults.filter(r => batch.some(t => t.keyword === r.keyword));

        const results = await Promise.allSettled(
          batch.map(task => {
            const taskResearch = research.find(r => r.keyword === task.keyword);
            return generateArticle(task, {
              keyword: task.keyword,
              slug: task.slug,
              category: task.category,
              categorySlug: task.categorySlug,
              paaQuestions: taskResearch?.paaQuestions || [],
              serpInsights: taskResearch?.recommendedHeadings || [],
            }, services);
          })
        );

        for (const result of results) {
          if (result.status === 'fulfilled' && result.value.deployed) {
            totalArticlesGenerated++;
            totalSeoScoreSum += result.value.seoScore;
            
            registerArticle({
              slug: result.value.slug,
              category: niche.slug,
              title: result.value.title,
              url: result.value.url,
              keywords: [result.value.keyword],
              inboundLinks: 0,
              outboundLinks: 0,
            });

            queueForPageSpeed(result.value.url, result.value.slug, niche.slug);
            
            console.log(`[V5 Swarm] ✅ ${result.value.title} | SEO: ${result.value.seoScore}/100 | ${result.value.url}`);
          }
        }

        if (i + BATCH_SIZE < tasks.length) {
          await new Promise(r => setTimeout(r, RATE_LIMITS.cloudflareAI.cooldownMs));
        }
      }

      const pagespeedApiKey = secrets.get('PAGESPEED_API_KEY') || secrets.get('GOOGLE_API_KEY');
      await processQueue(pagespeedApiKey, deployToKVWrapper, fetchFromKVWrapper);

      const linkSuggestions = findLinkOpportunities(10);
      if (linkSuggestions.length > 0) {
        console.log(`[V5 Swarm] 🔗 Link Architect: ${linkSuggestions.length} opportunities found`);
      }

      completedCategories.push(niche.slug);
      currentCategory = null;
      console.log(`[V5 Swarm] ✅ Category "${niche.niche}" complete! Total articles: ${totalArticlesGenerated}`);

      if (swarmRunning) {
        console.log('[V5 Swarm] ⏳ Cooling down 2 minutes before next category...');
        await new Promise(r => setTimeout(r, 2 * 60 * 1000));
      }
    }
  } catch (e: any) {
    console.error(`[V5 Swarm] ❌ Pipeline error: ${e.message}`);
  } finally {
    swarmRunning = false;
    console.log('[V5 Swarm] Pipeline stopped');
  }
}

router.post('/start', async (req: Request, res: Response) => {
  if (swarmRunning) {
    return res.json({ success: false, message: 'Swarm already running' });
  }
  runSwarmPipeline().catch(e => console.error('[V5] Pipeline crashed:', e.message));
  res.json({ success: true, message: 'V5 Swarm started' });
});

router.post('/stop', (req: Request, res: Response) => {
  swarmRunning = false;
  res.json({ success: true, message: 'V5 Swarm stopping...' });
});

router.get('/status', (req: Request, res: Response) => {
  res.json({
    running: swarmRunning,
    startedAt: swarmStartedAt,
    uptime: swarmStartedAt ? Date.now() - new Date(swarmStartedAt).getTime() : 0,
    currentCategory,
    completedCategories,
    totalArticlesGenerated,
    averageSeoScore: totalArticlesGenerated > 0 ? Math.round(totalSeoScoreSum / totalArticlesGenerated) : 0,
    pageSpeedQueueSize: getQueueSize(),
    linkGraph: getGraphStats(),
    agents: {
      scout: getScoutAgentConfig(),
      researcher: getResearchAgentConfig(),
      contentWriter: getContentAgentConfig(),
      qualityGate: getQualityAgentConfig(),
      pageSpeed: getPageSpeedAgentConfig(),
      linkArchitect: getLinkArchitectAgentConfig(),
    },
  });
});

router.get('/events', (req: Request, res: Response) => {
  const limit = parseInt(req.query.limit as string) || 50;
  const events = getEventLog().slice(-limit);
  res.json({ events, total: getEventLog().length });
});

router.post('/discover', async (req: Request, res: Response) => {
  try {
    const exclude = req.body?.exclude || completedCategories;
    const maxNiches = req.body?.maxNiches || 5;
    const niches = await discoverNiches(exclude, maxNiches);
    res.json({ success: true, niches });
  } catch (e: any) {
    res.json({ success: false, error: e.message });
  }
});

router.post('/generate', async (req: Request, res: Response) => {
  try {
    const { keywords, category, categorySlug } = req.body;
    if (!keywords?.length || !category || !categorySlug) {
      return res.status(400).json({ error: 'keywords, category, and categorySlug required' });
    }

    const tasks: KeywordTask[] = keywords.map((kw: string, i: number) => ({
      keyword: kw,
      slug: kw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      category,
      categorySlug,
      priority: (i < 3 ? 'high' : 'medium') as 'high' | 'medium',
    }));

    const results = await generateBatch(tasks, {}, services);
    
    for (const result of results) {
      if (result.deployed) {
        totalArticlesGenerated++;
        totalSeoScoreSum += result.seoScore;
      }
    }

    res.json({ success: true, results });
  } catch (e: any) {
    res.json({ success: false, error: e.message });
  }
});

router.get('/link-graph', (req: Request, res: Response) => {
  const stats = getGraphStats();
  const opportunities = findLinkOpportunities(20);
  res.json({ stats, opportunities });
});

export default router;
