import type { AgentConfig, ArticleResult } from '../types/agent';
import { AGENT_MODELS, QUALITY_GATES, SITE_DOMAIN } from '../config/swarm-config';

interface QualityReport {
  keyword: string;
  slug: string;
  passed: boolean;
  seoScore: number;
  issues: QualityIssue[];
  recommendations: string[];
  elementChecks: Record<string, boolean>;
}

interface QualityIssue {
  severity: 'critical' | 'warning' | 'info';
  category: string;
  message: string;
}

export function auditArticle(html: string, keyword: string, slug: string): QualityReport {
  const issues: QualityIssue[] = [];
  const recommendations: string[] = [];
  const elementChecks: Record<string, boolean> = {};
  let score = 60;

  const lower = html.toLowerCase();

  const hasTitle = lower.includes('<title>') && lower.includes(keyword.toLowerCase());
  elementChecks['title-with-keyword'] = hasTitle;
  if (hasTitle) score += 5;
  else issues.push({ severity: 'critical', category: 'SEO', message: 'Title missing or does not contain target keyword' });

  const hasMeta = lower.includes('meta name="description"');
  elementChecks['meta-description'] = hasMeta;
  if (hasMeta) score += 3;
  else issues.push({ severity: 'critical', category: 'SEO', message: 'Meta description missing' });

  const metaMatch = html.match(/content="([^"]*)"/);
  if (metaMatch && metaMatch[1].length > 160) {
    issues.push({ severity: 'warning', category: 'SEO', message: `Meta description too long (${metaMatch[1].length} chars, max 160)` });
  }

  const hasH1 = lower.includes('<h1');
  elementChecks['h1-heading'] = hasH1;
  if (hasH1) score += 3;
  else issues.push({ severity: 'critical', category: 'SEO', message: 'Missing H1 heading' });

  const h2Count = (lower.match(/<h2/g) || []).length;
  elementChecks['h2-headings'] = h2Count >= 3;
  if (h2Count >= 3) score += 2;
  else issues.push({ severity: 'warning', category: 'Structure', message: `Only ${h2Count} H2 headings (recommended: 3+)` });

  const hasArticleSchema = lower.includes('"@type":"article"') || lower.includes('"@type": "article"');
  elementChecks['article-schema'] = hasArticleSchema;
  if (hasArticleSchema) score += 3;
  else issues.push({ severity: 'warning', category: 'Schema', message: 'Article schema markup missing' });

  const hasFaqSchema = lower.includes('faqpage');
  elementChecks['faq-schema'] = hasFaqSchema;
  if (hasFaqSchema) score += 3;
  else issues.push({ severity: 'warning', category: 'Schema', message: 'FAQ schema markup missing' });

  const hasBreadcrumb = lower.includes('breadcrumblist');
  elementChecks['breadcrumb-schema'] = hasBreadcrumb;
  if (hasBreadcrumb) score += 2;
  else recommendations.push('Add breadcrumb schema markup');

  const hasOrgSchema = lower.includes('"@type":"organization"') || lower.includes('"@type": "organization"');
  elementChecks['organization-schema'] = hasOrgSchema;
  if (hasOrgSchema) score += 2;

  const imgCount = (lower.match(/<img/g) || []).length;
  elementChecks['images'] = imgCount >= 2;
  if (imgCount >= 2) score += 3;
  else issues.push({ severity: 'warning', category: 'Content', message: `Only ${imgCount} images (recommended: 2+)` });

  const altCount = (lower.match(/alt="[^"]+"/g) || []).length;
  elementChecks['images-with-alt'] = altCount >= imgCount;
  if (altCount >= imgCount && imgCount > 0) score += 2;
  else issues.push({ severity: 'warning', category: 'A11y', message: 'Some images missing alt text' });

  const hasVideo = lower.includes('lite-youtube') || lower.includes('youtube.com/embed');
  elementChecks['video-embed'] = hasVideo;
  if (hasVideo) score += 4;
  else recommendations.push('Add an embedded video for engagement');

  const hasTable = lower.includes('comparison-table') || lower.includes('<table');
  elementChecks['comparison-table'] = hasTable;
  if (hasTable) score += 2;
  else recommendations.push('Add product comparison table');

  const internalLinkCount = (html.match(new RegExp(`href="https://${SITE_DOMAIN.replace('.', '\\.')}`, 'g')) || []).length;
  elementChecks['internal-links'] = internalLinkCount >= 3;
  if (internalLinkCount >= 3) score += 3;
  if (internalLinkCount >= 6) score += 2;
  if (internalLinkCount < 3) issues.push({ severity: 'warning', category: 'SEO', message: `Only ${internalLinkCount} internal links (recommended: 3+)` });

  const hasCanonical = lower.includes('rel="canonical"');
  elementChecks['canonical-url'] = hasCanonical;
  if (hasCanonical) score += 1;
  else issues.push({ severity: 'warning', category: 'SEO', message: 'Missing canonical URL' });

  const hasPreconnect = lower.includes('rel="preconnect"');
  elementChecks['preconnect-hints'] = hasPreconnect;
  if (hasPreconnect) score += 1;

  const hasFetchPriority = lower.includes('fetchpriority="high"');
  elementChecks['hero-fetchpriority'] = hasFetchPriority;
  if (hasFetchPriority) score += 1;

  score = Math.min(score, 100);

  const passed = score >= QUALITY_GATES.minSeoScore;

  if (!passed) {
    recommendations.push(`SEO score ${score} is below minimum ${QUALITY_GATES.minSeoScore}. Fix critical issues first.`);
  }

  return {
    keyword,
    slug,
    passed,
    seoScore: score,
    issues,
    recommendations,
    elementChecks,
  };
}

export async function batchAudit(articles: Array<{ html: string; keyword: string; slug: string }>): Promise<QualityReport[]> {
  return articles.map(a => auditArticle(a.html, a.keyword, a.slug));
}

export function getQualityAgentConfig(): AgentConfig {
  return {
    name: 'QualityGate',
    role: 'SEO Quality Assurance & Validation',
    systemPrompt: `You are an SEO quality assurance specialist for ${SITE_DOMAIN}. Your job is to review generated articles and ensure they meet all quality gates before deployment.

Quality Gates:
- Minimum SEO score: ${QUALITY_GATES.minSeoScore}/100
- Minimum word count: ${QUALITY_GATES.minWordCount}
- Required elements: ${QUALITY_GATES.requiredElements.join(', ')}

Review each article for:
1. Keyword optimization (title, meta, H1, content)
2. Schema markup completeness (Article, FAQ, Breadcrumb, Organization)
3. Image optimization (alt text, lazy loading, fetchpriority)
4. Internal linking strategy
5. Video embed presence
6. Comparison table with affiliate links
7. Mobile-friendly responsive design
8. Performance hints (preconnect, fetchpriority)`,
    model: AGENT_MODELS.quality,
    maxRetries: 1,
    timeout: 30000,
  };
}
