import type { AgentConfig } from '../types/agent';
import { AGENT_MODELS, SITE_DOMAIN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_KV_NAMESPACE_ID } from '../config/swarm-config';

interface ArticleNode {
  slug: string;
  category: string;
  title: string;
  url: string;
  keywords: string[];
  inboundLinks: number;
  outboundLinks: number;
}

interface LinkSuggestion {
  sourceArticle: ArticleNode;
  targetArticle: ArticleNode;
  anchorText: string;
  relevanceScore: number;
  reason: string;
}

interface LinkGraph {
  nodes: Map<string, ArticleNode>;
  edges: Map<string, Set<string>>;
}

const linkGraph: LinkGraph = {
  nodes: new Map(),
  edges: new Map(),
};

export function registerArticle(article: ArticleNode) {
  const key = `${article.category}/${article.slug}`;
  linkGraph.nodes.set(key, article);
  if (!linkGraph.edges.has(key)) {
    linkGraph.edges.set(key, new Set());
  }
}

export function registerLink(sourceKey: string, targetKey: string) {
  if (!linkGraph.edges.has(sourceKey)) {
    linkGraph.edges.set(sourceKey, new Set());
  }
  linkGraph.edges.get(sourceKey)!.add(targetKey);
  
  const target = linkGraph.nodes.get(targetKey);
  if (target) target.inboundLinks++;
  const source = linkGraph.nodes.get(sourceKey);
  if (source) source.outboundLinks++;
}

export function findLinkOpportunities(maxSuggestions: number = 20): LinkSuggestion[] {
  const suggestions: LinkSuggestion[] = [];
  const nodes = Array.from(linkGraph.nodes.values());

  for (const source of nodes) {
    const sourceKey = `${source.category}/${source.slug}`;
    const existingLinks = linkGraph.edges.get(sourceKey) || new Set();

    for (const target of nodes) {
      const targetKey = `${target.category}/${target.slug}`;
      if (sourceKey === targetKey) continue;
      if (existingLinks.has(targetKey)) continue;

      const relevance = calculateRelevance(source, target);
      if (relevance > 0.3) {
        suggestions.push({
          sourceArticle: source,
          targetArticle: target,
          anchorText: generateAnchorText(target),
          relevanceScore: relevance,
          reason: getRelevanceReason(source, target, relevance),
        });
      }
    }
  }

  suggestions.sort((a, b) => {
    const aScore = a.relevanceScore + (a.targetArticle.inboundLinks < 3 ? 0.3 : 0);
    const bScore = b.relevanceScore + (b.targetArticle.inboundLinks < 3 ? 0.3 : 0);
    return bScore - aScore;
  });

  return suggestions.slice(0, maxSuggestions);
}

function calculateRelevance(source: ArticleNode, target: ArticleNode): number {
  let score = 0;

  if (source.category === target.category) {
    score += 0.4;
  }

  const sourceWords = new Set(source.slug.split('-'));
  const targetWords = new Set(target.slug.split('-'));
  const commonWords = [...sourceWords].filter(w => targetWords.has(w) && w.length > 3);
  score += Math.min(commonWords.length * 0.15, 0.4);

  if (source.keywords && target.keywords) {
    const sourceKW = new Set(source.keywords.map(k => k.toLowerCase()));
    const targetKW = new Set(target.keywords.map(k => k.toLowerCase()));
    const commonKW = [...sourceKW].filter(k => targetKW.has(k));
    score += Math.min(commonKW.length * 0.1, 0.3);
  }

  if (target.inboundLinks < 3) score += 0.1;

  return Math.min(score, 1);
}

function generateAnchorText(target: ArticleNode): string {
  const words = target.slug.split('-');
  if (words.length <= 4) {
    return words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  return words.slice(0, 4).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function getRelevanceReason(source: ArticleNode, target: ArticleNode, score: number): string {
  const reasons: string[] = [];
  if (source.category === target.category) reasons.push('same category');
  if (target.inboundLinks < 3) reasons.push('underlinked article');
  if (score > 0.7) reasons.push('high keyword overlap');
  return reasons.join(', ') || 'topical relevance';
}

export function getGraphStats(): {
  totalArticles: number;
  totalLinks: number;
  avgInboundLinks: number;
  orphanedArticles: ArticleNode[];
  topLinked: ArticleNode[];
} {
  const nodes = Array.from(linkGraph.nodes.values());
  const totalLinks = Array.from(linkGraph.edges.values()).reduce((sum, set) => sum + set.size, 0);
  
  const orphaned = nodes.filter(n => n.inboundLinks === 0);
  const sorted = [...nodes].sort((a, b) => b.inboundLinks - a.inboundLinks);

  return {
    totalArticles: nodes.length,
    totalLinks,
    avgInboundLinks: nodes.length > 0 ? Math.round(totalLinks / nodes.length * 10) / 10 : 0,
    orphanedArticles: orphaned,
    topLinked: sorted.slice(0, 10),
  };
}

export async function injectLinks(
  html: string,
  suggestions: LinkSuggestion[],
  maxLinks: number = 5
): Promise<{ html: string; linksAdded: number }> {
  let modified = html;
  let added = 0;

  for (const suggestion of suggestions.slice(0, maxLinks)) {
    const target = suggestion.targetArticle;
    const url = `https://${SITE_DOMAIN}/${target.category}/${target.slug}`;
    const anchor = suggestion.anchorText;

    const searchTerms = anchor.toLowerCase().split(' ').filter(w => w.length > 3);
    
    for (const term of searchTerms) {
      const regex = new RegExp(`(?<![<a[^>]*>])\\b(${term})\\b(?![^<]*<\/a>)`, 'i');
      if (regex.test(modified)) {
        modified = modified.replace(regex, `<a href="${url}">${anchor}</a>`);
        added++;
        break;
      }
    }
  }

  return { html: modified, linksAdded: added };
}

export function getLinkArchitectAgentConfig(): AgentConfig {
  return {
    name: 'LinkArchitect',
    role: 'Internal Linking & Topical Authority',
    systemPrompt: `You are an internal linking specialist for ${SITE_DOMAIN}. Your job is to build and maintain a strong internal link network across all article categories to maximize topical authority and search rankings.

Strategy:
1. Map all existing articles and their internal links
2. Identify orphaned articles (no inbound links)
3. Find natural linking opportunities based on keyword overlap
4. Prioritize underlinked articles that need link equity
5. Maintain a balanced link graph (every article should have 3+ inbound links)
6. Use descriptive anchor text (not "click here" or "read more")
7. Prefer same-category links but also create cross-category connections
8. Never create circular link loops (A→B→C→A)`,
    model: AGENT_MODELS.linkArchitect,
    maxRetries: 1,
    timeout: 60000,
  };
}

export function clearGraph() {
  linkGraph.nodes.clear();
  linkGraph.edges.clear();
}
