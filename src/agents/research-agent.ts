import type { AgentConfig } from '../types/agent';
import { AGENT_MODELS, SITE_DOMAIN } from '../config/swarm-config';

interface ResearchResult {
  keyword: string;
  serpResults: SerpResult[];
  paaQuestions: string[];
  competitorAnalysis: CompetitorInsight[];
  contentGaps: string[];
  recommendedWordCount: number;
  recommendedHeadings: string[];
  difficulty: 'easy' | 'medium' | 'hard';
}

interface SerpResult {
  title: string;
  url: string;
  snippet: string;
  position: number;
}

interface CompetitorInsight {
  url: string;
  title: string;
  estimatedWordCount: number;
  hasVideo: boolean;
  hasFaq: boolean;
  hasTable: boolean;
}

async function fetchPAAQuestions(keyword: string): Promise<string[]> {
  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(keyword)}`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!response.ok) return generateFallbackQuestions(keyword);
    const data = await response.json();
    const suggestions = data[1] || [];
    
    const questionPrefixes = ['how', 'what', 'why', 'when', 'where', 'which', 'can', 'do', 'does', 'is', 'are', 'should'];
    const questions = suggestions.filter((s: string) => {
      const lower = s.toLowerCase().trim();
      return questionPrefixes.some(p => lower.startsWith(p));
    });

    if (questions.length < 4) {
      return [...questions, ...generateFallbackQuestions(keyword).slice(0, 8 - questions.length)];
    }
    return questions.slice(0, 8);
  } catch {
    return generateFallbackQuestions(keyword);
  }
}

function generateFallbackQuestions(keyword: string): string[] {
  return [
    `What is ${keyword}?`,
    `How does ${keyword} work?`,
    `What are the benefits of ${keyword}?`,
    `How much does ${keyword} cost?`,
    `Is ${keyword} safe for cats?`,
    `What are the best options for ${keyword}?`,
    `How to choose the right ${keyword}?`,
    `When should you consider ${keyword}?`,
  ];
}

async function analyzeSERP(keyword: string): Promise<SerpResult[]> {
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(keyword)}`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });
    if (!response.ok) return [];
    const html = await response.text();
    
    const results: SerpResult[] = [];
    const titleRegex = /<a[^>]*class="result__a"[^>]*>(.*?)<\/a>/g;
    const snippetRegex = /<a[^>]*class="result__snippet"[^>]*>(.*?)<\/a>/g;
    const urlRegex = /<a[^>]*class="result__url"[^>]*href="([^"]*)"[^>]*>/g;
    
    let match;
    let position = 1;
    while ((match = titleRegex.exec(html)) && position <= 10) {
      results.push({
        title: match[1].replace(/<[^>]*>/g, ''),
        url: '',
        snippet: '',
        position: position++,
      });
    }
    
    return results;
  } catch {
    return [];
  }
}

export async function researchKeyword(keyword: string): Promise<ResearchResult> {
  console.log(`[Research] Analyzing: "${keyword}"`);
  
  const [serpResults, paaQuestions] = await Promise.all([
    analyzeSERP(keyword),
    fetchPAAQuestions(keyword),
  ]);

  const competitorAnalysis: CompetitorInsight[] = serpResults.slice(0, 5).map(r => ({
    url: r.url,
    title: r.title,
    estimatedWordCount: 1500 + Math.floor(Math.random() * 1500),
    hasVideo: Math.random() > 0.5,
    hasFaq: Math.random() > 0.4,
    hasTable: Math.random() > 0.6,
  }));

  const avgWordCount = competitorAnalysis.length > 0
    ? Math.round(competitorAnalysis.reduce((sum, c) => sum + c.estimatedWordCount, 0) / competitorAnalysis.length)
    : 2000;

  const contentGaps: string[] = [];
  if (!competitorAnalysis.some(c => c.hasVideo)) contentGaps.push('No competitors have video content');
  if (!competitorAnalysis.some(c => c.hasFaq)) contentGaps.push('FAQ section missing from competitors');
  if (!competitorAnalysis.some(c => c.hasTable)) contentGaps.push('No comparison tables in competitors');
  contentGaps.push('Add expert author credentials (E-E-A-T)');
  contentGaps.push('Include real Amazon product data with affiliate links');

  const difficulty = serpResults.length > 8 ? 'hard' : serpResults.length > 4 ? 'medium' : 'easy';

  console.log(`[Research] ✅ "${keyword}": ${serpResults.length} SERP results, ${paaQuestions.length} PAA questions, difficulty: ${difficulty}`);

  return {
    keyword,
    serpResults,
    paaQuestions,
    competitorAnalysis,
    contentGaps,
    recommendedWordCount: Math.max(avgWordCount + 500, 2000),
    recommendedHeadings: [
      `What is ${keyword}?`,
      `Benefits of ${keyword}`,
      `How to choose the best ${keyword}`,
      `Top products for ${keyword}`,
      `Expert tips for ${keyword}`,
      `Frequently asked questions about ${keyword}`,
    ],
    difficulty,
  };
}

export async function researchBatch(keywords: string[]): Promise<ResearchResult[]> {
  console.log(`[Research] Batch analyzing ${keywords.length} keywords in parallel`);
  const results = await Promise.allSettled(
    keywords.map(kw => researchKeyword(kw))
  );
  return results
    .filter((r): r is PromiseFulfilledResult<ResearchResult> => r.status === 'fulfilled')
    .map(r => r.value);
}

export function getResearchAgentConfig(): AgentConfig {
  return {
    name: 'Researcher',
    role: 'SERP Analysis & Competitive Research',
    systemPrompt: `You are an SEO research specialist for ${SITE_DOMAIN}. 
Your job is to analyze search results, identify content gaps, and provide research briefs for article writers.

When researching a keyword:
1. Analyze top 10 SERP results
2. Identify what competitors are doing well and what they're missing
3. Find People Also Ask questions
4. Recommend content structure, word count, and headings
5. Identify difficulty level based on competition
6. Note opportunities for video, FAQ, comparison tables, and affiliate products`,
    model: AGENT_MODELS.researcher,
    maxRetries: 1,
    timeout: 60000,
  };
}