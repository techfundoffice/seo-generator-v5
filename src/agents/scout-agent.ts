import type { AgentConfig, CategoryDiscovery, KeywordTask } from '../types/agent';
import { AGENT_MODELS, SITE_DOMAIN, RATE_LIMITS } from '../config/swarm-config';

const BANNED_TERMS = [
  'affiliate', 'discount', 'coupon', 'deals', 'cheap', 'free',
  'buy now', 'click here', 'limited time', 'act now', 'order now',
  'promotion', 'promo', 'clearance', 'sale', 'best price',
  'sponsored', 'ad', 'advertisement',
];

const CAT_SEED_TOPICS = [
  'cat health', 'cat grooming', 'cat nutrition', 'cat behavior',
  'cat toys', 'cat beds', 'cat carriers', 'cat training',
  'cat dental care', 'cat anxiety', 'cat allergies', 'cat breeds',
  'indoor cats', 'kitten care', 'senior cat care', 'cat safety',
  'cat scratching posts', 'cat food reviews', 'cat supplements',
  'cat travel', 'cat photography', 'cat adoption', 'cat insurance',
  'cat wellness', 'cat hydration', 'cat weight management',
];

async function fetchGoogleAutocomplete(query: string): Promise<string[]> {
  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!response.ok) return [];
    const data = await response.json();
    return (data[1] || []).filter((s: string) => typeof s === 'string');
  } catch (e) {
    return [];
  }
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function containsBannedTerm(text: string): boolean {
  const lower = text.toLowerCase();
  return BANNED_TERMS.some(term => lower.includes(term));
}

function isCatRelated(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('cat') || lower.includes('kitten') || lower.includes('feline');
}

export async function discoverNiches(
  excludeCategories: string[] = [],
  maxNiches: number = 5
): Promise<CategoryDiscovery[]> {
  console.log(`[Scout] Starting niche discovery (excluding ${excludeCategories.length} categories)`);
  const discoveries: CategoryDiscovery[] = [];
  const seenSlugs = new Set(excludeCategories.map(c => slugify(c)));

  for (const seed of CAT_SEED_TOPICS) {
    if (discoveries.length >= maxNiches) break;

    const suggestions = await fetchGoogleAutocomplete(seed);
    await new Promise(r => setTimeout(r, RATE_LIMITS.googleAutocomplete.cooldownMs));

    const catSuggestions = suggestions
      .filter(s => isCatRelated(s) && !containsBannedTerm(s))
      .slice(0, 5);

    for (const suggestion of catSuggestions) {
      const slug = slugify(suggestion);
      if (seenSlugs.has(slug) || slug.length < 5) continue;

      const keywords = await fetchGoogleAutocomplete(suggestion);
      await new Promise(r => setTimeout(r, RATE_LIMITS.googleAutocomplete.cooldownMs));
      
      const validKeywords = keywords
        .filter(k => isCatRelated(k) && !containsBannedTerm(k) && k !== suggestion)
        .slice(0, 10);

      if (validKeywords.length >= 3) {
        seenSlugs.add(slug);
        discoveries.push({
          niche: suggestion,
          slug,
          keywords: validKeywords,
          rationale: `Discovered via Google autocomplete from seed "${seed}" with ${validKeywords.length} keyword variations`,
          estimatedVolume: validKeywords.length * 1000,
        });
        console.log(`[Scout] ✅ Found niche: "${suggestion}" (${validKeywords.length} keywords)`);
      }
    }
  }

  console.log(`[Scout] Discovery complete: ${discoveries.length} niches found`);
  return discoveries;
}

export async function expandKeywords(
  category: string,
  existingKeywords: string[] = [],
  maxKeywords: number = 10
): Promise<string[]> {
  console.log(`[Scout] Expanding keywords for "${category}"`);
  const seen = new Set(existingKeywords.map(k => k.toLowerCase()));
  const newKeywords: string[] = [];

  const prefixes = ['best', 'how to', 'why do', 'when to', 'what is', 'can you', 'should i', 'top'];
  
  for (const prefix of prefixes) {
    if (newKeywords.length >= maxKeywords) break;
    const query = `${prefix} ${category}`;
    const suggestions = await fetchGoogleAutocomplete(query);
    await new Promise(r => setTimeout(r, RATE_LIMITS.googleAutocomplete.cooldownMs));

    for (const s of suggestions) {
      const lower = s.toLowerCase();
      if (!seen.has(lower) && isCatRelated(s) && !containsBannedTerm(s)) {
        seen.add(lower);
        newKeywords.push(s);
      }
    }
  }

  console.log(`[Scout] Found ${newKeywords.length} new keywords for "${category}"`);
  return newKeywords;
}

export function getScoutAgentConfig(): AgentConfig {
  return {
    name: 'Scout',
    role: 'Niche Discovery Specialist',
    systemPrompt: `You are an SEO niche discovery specialist for ${SITE_DOMAIN}, a cat boarding and grooming business.
Your job is to find profitable, untapped content niches related to cats, cat care, and cat products.

Rules:
- Only suggest cat-related niches
- Avoid generic/oversaturated topics
- Focus on niches with buying intent (product reviews, comparisons, how-to guides)
- Each niche should support at least 10 unique articles
- Prioritize niches with Amazon affiliate potential
- Never suggest niches containing banned marketing terms`,
    model: AGENT_MODELS.scout,
    maxRetries: 2,
    timeout: 120000,
  };
}

export function buildKeywordTasks(
  discovery: CategoryDiscovery,
  existingArticles: Set<string> = new Set()
): KeywordTask[] {
  return discovery.keywords
    .map((kw, i) => ({
      keyword: kw,
      slug: slugify(kw),
      category: discovery.niche,
      categorySlug: discovery.slug,
      priority: (i < 3 ? 'high' : i < 7 ? 'medium' : 'low') as 'high' | 'medium' | 'low',
      searchVolume: Math.max(100, discovery.estimatedVolume - (i * 200)),
    }))
    .filter(t => !existingArticles.has(t.slug));
}