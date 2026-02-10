import type { AgentConfig, ArticleResult, KeywordTask } from '../types/agent';
import { AGENT_MODELS, SITE_DOMAIN, AFFILIATE_TAG, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_KV_NAMESPACE_ID } from '../config/swarm-config';

interface ArticleContent {
  title: string;
  metaDescription: string;
  html: string;
  wordCount: number;
  headings: string[];
  faqItems: Array<{ question: string; answer: string }>;
  images: Array<{ url: string; alt: string }>;
  videoEmbed?: { id: string; title: string; channel: string };
  amazonProducts: Array<{ asin: string; title: string; price: string; url: string }>;
  comparisonTable?: { headers: string[]; rows: string[][] };
  internalLinks: string[];
  seoScore: number;
  schema: any;
}

interface GenerationContext {
  keyword: string;
  slug: string;
  category: string;
  categorySlug: string;
  paaQuestions: string[];
  serpInsights: string[];
  existingArticles: string[];
  crossCategoryArticles: string[];
}

export async function generateArticle(
  task: KeywordTask,
  context: Partial<GenerationContext>,
  services: {
    cloudflareAI: (prompt: string, systemPrompt: string) => Promise<string>;
    generateImages: (keyword: string, category: string, slug: string) => Promise<Array<{ url: string; alt: string }>>;
    fetchAmazonProducts: (keyword: string) => Promise<Array<{ asin: string; title: string; price: string; url: string }>>;
    findVideo: (keyword: string, category: string) => Promise<{ id: string; title: string; channel: string } | null>;
    deployToKV: (key: string, html: string) => Promise<boolean>;
    fetchExistingArticles: (category: string) => Promise<string[]>;
    fetchCrossCategoryArticles: () => Promise<Array<{ slug: string; category: string; title: string }>>;
  }
): Promise<ArticleResult> {
  const start = Date.now();
  const slug = task.slug;
  const keyword = task.keyword;
  const categorySlug = task.categorySlug;

  console.log(`[Content] Generating: "${keyword}"`);

  try {
    const [amazonProducts, video, existingArticles, crossArticles] = await Promise.all([
      services.fetchAmazonProducts(keyword),
      services.findVideo(keyword, task.category),
      services.fetchExistingArticles(categorySlug),
      services.fetchCrossCategoryArticles(),
    ]);

    const paaQuestions = context.paaQuestions || [];

    const internalLinks = buildInternalLinks(existingArticles, crossArticles, slug, categorySlug);

    const systemPrompt = buildSystemPrompt(task, internalLinks);
    const userPrompt = buildUserPrompt(task, paaQuestions, amazonProducts, video, internalLinks);

    const aiResponse = await services.cloudflareAI(userPrompt, systemPrompt);

    let article: any;
    try {
      article = JSON.parse(aiResponse);
    } catch {
      article = parseMarkdownToArticle(aiResponse, keyword);
    }

    const images = await services.generateImages(keyword, categorySlug, slug);

    const html = buildFullHTML({
      title: article.title || formatTitle(keyword),
      metaDescription: article.metaDescription || `Expert guide on ${keyword} for cat owners. Learn everything about ${keyword} with our comprehensive 2026 guide.`,
      keyword,
      slug,
      categorySlug,
      content: article.content || article.sections || aiResponse,
      faqItems: article.faqItems || paaQuestions.map((q: string) => ({ question: q, answer: `Learn about ${q.toLowerCase()} in our expert guide.` })),
      images,
      video,
      amazonProducts,
      comparisonTable: buildComparisonTable(amazonProducts, categorySlug, keyword),
      internalLinks,
    });

    const seoScore = calculateSEOScore(html, keyword, images, video, amazonProducts, internalLinks, paaQuestions);

    const kvKey = `${categorySlug}:${slug}`;
    const deployed = await services.deployToKV(kvKey, html);
    
    const url = `https://${SITE_DOMAIN}/${categorySlug}/${slug}`;
    const duration = Date.now() - start;

    console.log(`[Content] ✅ "${keyword}" | SEO: ${seoScore}/100 | ${duration}ms | ${deployed ? 'DEPLOYED' : 'FAILED'}`);

    return {
      keyword,
      slug,
      url,
      seoScore,
      title: article.title || formatTitle(keyword),
      deployed,
    };
  } catch (e: any) {
    console.error(`[Content] ❌ "${keyword}": ${e.message}`);
    return {
      keyword,
      slug,
      url: `https://${SITE_DOMAIN}/${categorySlug}/${slug}`,
      seoScore: 0,
      title: formatTitle(keyword),
      deployed: false,
    };
  }
}

function formatTitle(keyword: string): string {
  const words = keyword.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1));
  return `${words.join(' ')}: Complete Expert Guide 2026`;
}

function buildInternalLinks(
  sameCategory: string[],
  crossCategory: Array<{ slug: string; category: string; title: string }>,
  currentSlug: string,
  currentCategory: string
): string[] {
  const links: string[] = [];
  for (const s of sameCategory) {
    if (s !== currentSlug) {
      links.push(`https://${SITE_DOMAIN}/${currentCategory}/${s}`);
    }
  }
  for (const a of crossCategory.slice(0, 5)) {
    links.push(`https://${SITE_DOMAIN}/${a.category}/${a.slug}`);
  }
  return links.slice(0, 15);
}

function buildSystemPrompt(task: KeywordTask, internalLinks: string[]): string {
  return `You are an expert SEO content writer for ${SITE_DOMAIN}, a cat boarding and grooming business.
Write a comprehensive, engaging, and SEO-optimized article about "${task.keyword}".

Requirements:
- Target keyword: "${task.keyword}" (use naturally 3-5 times)
- Word count: 2000-3000 words
- Include 5-7 H2 headings with relevant subheadings
- Write in a warm, authoritative tone as a cat care expert
- Include practical tips and actionable advice
- Reference credible veterinary sources
- Avoid AI-sounding patterns like "In conclusion" or "It's important to note"

Return a JSON object with: title, metaDescription, content (HTML string), faqItems (array of {question, answer})`;
}

function buildUserPrompt(
  task: KeywordTask,
  paaQuestions: string[],
  amazonProducts: any[],
  video: any,
  internalLinks: string[]
): string {
  let prompt = `Write an expert article about "${task.keyword}" in the "${task.category}" category.\n\n`;
  
  if (paaQuestions.length) {
    prompt += `Answer these "People Also Ask" questions in your FAQ section:\n${paaQuestions.map(q => `- ${q}`).join('\n')}\n\n`;
  }
  
  if (amazonProducts.length) {
    prompt += `Reference these Amazon products naturally:\n${amazonProducts.map(p => `- ${p.title} ($${p.price}, ASIN: ${p.asin})`).join('\n')}\n\n`;
  }

  if (video) {
    prompt += `Mention this relevant video: "${video.title}" by ${video.channel}\n\n`;
  }

  if (internalLinks.length) {
    prompt += `Include internal links to: ${internalLinks.slice(0, 5).join(', ')}\n`;
  }

  return prompt;
}

function parseMarkdownToArticle(markdown: string, keyword: string): any {
  return {
    title: formatTitle(keyword),
    metaDescription: `Expert guide on ${keyword} for cat owners.`,
    content: markdown,
    faqItems: [],
  };
}

function buildComparisonTable(products: any[], category: string, keyword: string): { headers: string[]; rows: string[][] } {
  if (products.length === 0) {
    return {
      headers: ['Product', 'Best For', 'Price Range', 'Rating'],
      rows: [
        ['Premium Option', 'Quality-conscious owners', '$$$', '4.8/5'],
        ['Best Value', 'Budget-friendly choice', '$$', '4.5/5'],
        ['Top Pick', 'Most popular choice', '$$', '4.7/5'],
      ]
    };
  }
  return {
    headers: ['Product Name', 'Price', 'Key Features', 'Rating', 'Buy'],
    rows: products.map(p => [
      p.title.slice(0, 60),
      `$${p.price}`,
      'Premium quality',
      '4.5/5',
      `<a href="https://www.amazon.com/dp/${p.asin}?tag=${AFFILIATE_TAG}" rel="nofollow sponsored" target="_blank">View on Amazon</a>`,
    ]),
  };
}

function buildFullHTML(data: any): string {
  const { title, metaDescription, keyword, slug, categorySlug, content, faqItems, images, video, amazonProducts, comparisonTable, internalLinks } = data;
  
  const heroImage = images[0];
  const sectionImage = images[1];
  
  const videoHtml = video ? `
    <section class="video-section">
      <h2>Watch: ${video.title}</h2>
      <lite-youtube videoid="${video.id}" title="${video.title}" posterloading="lazy">
        <a href="https://youtube.com/watch?v=${video.id}" class="lty-playbtn" title="Play Video"><span class="lyt-visually-hidden">Play Video: ${video.title}</span></a>
      </lite-youtube>
    </section>` : '';

  const faqHtml = faqItems.length > 0 ? `
    <section class="faq-section" itemscope itemtype="https://schema.org/FAQPage">
      <h2>Frequently Asked Questions About ${keyword}</h2>
      ${faqItems.map((f: any) => `
        <div class="faq-item" itemscope itemprop="mainEntity" itemtype="https://schema.org/Question">
          <h3 itemprop="name">${f.question}</h3>
          <div itemscope itemprop="acceptedAnswer" itemtype="https://schema.org/Answer">
            <p itemprop="text">${f.answer}</p>
          </div>
        </div>`).join('')}
    </section>` : '';

  const tableHtml = comparisonTable ? `
    <section class="comparison-section">
      <h2>Product Comparison: ${keyword}</h2>
      <div class="table-responsive">
        <table class="comparison-table">
          <thead><tr>${comparisonTable.headers.map((h: string) => `<th>${h}</th>`).join('')}</tr></thead>
          <tbody>${comparisonTable.rows.map((row: string[]) => `<tr>${row.map((cell: string) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>
    </section>` : '';

  const linksHtml = internalLinks.length > 0 ? `
    <section class="related-articles">
      <h2>Related Articles</h2>
      <ul>${internalLinks.slice(0, 6).map((l: string) => {
        const parts = l.split('/');
        const linkSlug = parts[parts.length - 1];
        const linkTitle = linkSlug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        return `<li><a href="${l}">${linkTitle}</a></li>`;
      }).join('')}</ul>
    </section>` : '';

  const articleSchema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": title,
    "description": metaDescription,
    "author": { "@type": "Organization", "name": "Cats Luv Us", "url": `https://${SITE_DOMAIN}` },
    "publisher": { "@type": "Organization", "name": "Cats Luv Us", "logo": { "@type": "ImageObject", "url": `https://${SITE_DOMAIN}/logo.png` } },
    "datePublished": new Date().toISOString(),
    "dateModified": new Date().toISOString(),
    "image": heroImage?.url || '',
    "mainEntityOfPage": { "@type": "WebPage", "@id": `https://${SITE_DOMAIN}/${categorySlug}/${slug}` },
  });

  const breadcrumbSchema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      { "@type": "ListItem", "position": 1, "name": "Home", "item": `https://${SITE_DOMAIN}` },
      { "@type": "ListItem", "position": 2, "name": categorySlug.replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()), "item": `https://${SITE_DOMAIN}/${categorySlug}` },
      { "@type": "ListItem", "position": 3, "name": title },
    ],
  });

  const orgSchema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": "Cats Luv Us Boarding Hotel & Grooming",
    "url": `https://${SITE_DOMAIN}`,
    "telephone": "+1-949-582-1732",
    "address": { "@type": "PostalAddress", "streetAddress": "27601 Forbes Rd #25", "addressLocality": "Laguna Niguel", "addressRegion": "CA", "postalCode": "92677" },
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} | Cats Luv Us</title>
  <meta name="description" content="${metaDescription}">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://${SITE_DOMAIN}/${categorySlug}/${slug}">
  <link rel="preconnect" href="https://pub-2f68c648b05c4980b1e673392944fbe0.r2.dev">
  <link rel="preconnect" href="https://pagead2.googlesyndication.com">
  <script type="application/ld+json">${articleSchema}</script>
  <script type="application/ld+json">${breadcrumbSchema}</script>
  <script type="application/ld+json">${orgSchema}</script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; line-height: 1.7; color: #1a1a2e; max-width: 800px; margin: 0 auto; padding: 20px; }
    h1 { font-size: 2rem; margin-bottom: 1rem; color: #16213e; }
    h2 { font-size: 1.5rem; margin: 2rem 0 1rem; color: #0f3460; border-bottom: 2px solid #e94560; padding-bottom: 0.5rem; }
    h3 { font-size: 1.2rem; margin: 1.5rem 0 0.5rem; }
    p { margin-bottom: 1rem; }
    img { max-width: 100%; height: auto; border-radius: 8px; margin: 1rem 0; }
    .hero-image { width: 100%; aspect-ratio: 16/9; object-fit: cover; }
    .breadcrumb { font-size: 0.85rem; color: #666; margin-bottom: 1rem; }
    .breadcrumb a { color: #0f3460; text-decoration: none; }
    .faq-section { background: #f8f9fa; padding: 2rem; border-radius: 8px; margin: 2rem 0; }
    .faq-item { margin-bottom: 1.5rem; }
    .faq-item h3 { color: #e94560; }
    .comparison-table { width: 100%; border-collapse: collapse; margin: 1rem 0; }
    .comparison-table th, .comparison-table td { padding: 12px; border: 1px solid #ddd; text-align: left; }
    .comparison-table th { background: #0f3460; color: white; }
    .comparison-table tr:nth-child(even) { background: #f8f9fa; }
    .table-responsive { overflow-x: auto; }
    .related-articles ul { list-style: none; }
    .related-articles li { margin: 0.5rem 0; }
    .related-articles a { color: #0f3460; text-decoration: none; border-bottom: 1px solid #e94560; }
    lite-youtube { display: block; max-width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 8px; margin: 1rem 0; position: relative; }
    .lty-playbtn { display: block; width: 68px; height: 48px; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); cursor: pointer; background: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 68 48"><path d="M66.52 7.74c-.78-2.93-2.49-5.41-5.42-6.19C55.79.13 34 0 34 0S12.21.13 6.9 1.55C3.97 2.33 2.27 4.81 1.48 7.74.06 13.05 0 24 0 24s.06 10.95 1.48 16.26c.78 2.93 2.49 5.41 5.42 6.19C12.21 47.87 34 48 34 48s21.79-.13 27.1-1.55c2.93-.78 4.64-3.26 5.42-6.19C67.94 34.95 68 24 68 24s-.06-10.95-1.48-16.26z" fill="red"/><path d="M45 24 27 14v20" fill="white"/></svg>') no-repeat center; border: none; }
    @media (max-width: 768px) { body { padding: 15px; } h1 { font-size: 1.5rem; } h2 { font-size: 1.3rem; } }
  </style>
</head>
<body>
  <nav class="breadcrumb" aria-label="Breadcrumb">
    <a href="https://${SITE_DOMAIN}">Home</a> &rsaquo;
    <a href="https://${SITE_DOMAIN}/${categorySlug}">${categorySlug.replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())}</a> &rsaquo;
    <span>${title}</span>
  </nav>
  
  ${heroImage ? `<img class="hero-image" src="${heroImage.url}" alt="${heroImage.alt}" width="800" height="450" fetchpriority="high" loading="eager">` : ''}
  
  <article itemscope itemtype="https://schema.org/Article">
    <h1 itemprop="headline">${title}</h1>
    <div itemprop="articleBody">
      ${typeof content === 'string' ? content : '<p>Content generation in progress...</p>'}
    </div>
    
    ${sectionImage ? `<img src="${sectionImage.url}" alt="${sectionImage.alt}" width="800" height="450" loading="lazy">` : ''}
    
    ${videoHtml}
    ${tableHtml}
    ${faqHtml}
    ${linksHtml}
  </article>
  
  <script>class LiteYouTube extends HTMLElement{connectedCallback(){this.style.backgroundImage=\`url(https://i.ytimg.com/vi/\${this.getAttribute("videoid")}/hqdefault.jpg)\`;this.style.backgroundSize="cover";this.style.backgroundPosition="center";this.addEventListener("click",()=>{const i=document.createElement("iframe");i.src=\`https://www.youtube-nocookie.com/embed/\${this.getAttribute("videoid")}?autoplay=1\`;i.allow="accelerometer;autoplay;encrypted-media;gyroscope;picture-in-picture";i.allowFullscreen=true;i.style.cssText="width:100%;height:100%;position:absolute;top:0;left:0;border:0";this.style.position="relative";this.innerHTML="";this.appendChild(i)},{ once: true })}}customElements.define("lite-youtube",LiteYouTube);</script>
</body>
</html>`;
}

function calculateSEOScore(
  html: string,
  keyword: string,
  images: any[],
  video: any,
  products: any[],
  internalLinks: string[],
  paaQuestions: string[]
): number {
  let score = 60;
  
  const lower = html.toLowerCase();
  const kw = keyword.toLowerCase();
  
  if (lower.includes(`<title>`) && lower.includes(kw)) score += 5;
  if (lower.includes(`<meta name="description"`) && lower.includes(kw)) score += 3;
  if (lower.includes(`<h1`) && lower.includes(kw)) score += 3;
  if (lower.includes('application/ld+json')) score += 3;
  if (lower.includes('faqpage')) score += 3;
  if (lower.includes('breadcrumblist')) score += 2;
  if (lower.includes('organization')) score += 2;
  if (images.length >= 2) score += 3;
  if (images.some(i => i.alt)) score += 2;
  if (video) score += 4;
  if (lower.includes('lite-youtube')) score += 2;
  if (products.length > 0) score += 3;
  if (lower.includes('comparison-table')) score += 2;
  if (internalLinks.length >= 3) score += 3;
  if (internalLinks.length >= 6) score += 2;
  if (paaQuestions.length >= 4) score += 2;
  
  return Math.min(score, 100);
}

export async function generateBatch(
  tasks: KeywordTask[],
  context: Partial<GenerationContext>,
  services: any
): Promise<ArticleResult[]> {
  console.log(`[Content] Batch generating ${tasks.length} articles in parallel`);
  const results = await Promise.allSettled(
    tasks.map(task => generateArticle(task, context, services))
  );
  return results
    .filter((r): r is PromiseFulfilledResult<ArticleResult> => r.status === 'fulfilled')
    .map(r => r.value);
}

export function getContentAgentConfig(): AgentConfig {
  return {
    name: 'ContentWriter',
    role: 'SEO Article Generation Specialist',
    systemPrompt: `You are an expert SEO content writer for ${SITE_DOMAIN}. You produce high-quality, comprehensive articles optimized for search engines and designed to rank #1 on Google.
    
Every article must include:
- Engaging, keyword-optimized title
- Meta description under 155 characters
- 2000-3000 words of expert content
- FAQ section answering real "People Also Ask" questions
- Product comparison tables with Amazon affiliate links
- Internal links to related articles
- Video embed
- Multiple AI-generated images with alt text
- Complete schema markup (Article, FAQ, Breadcrumb, Organization)`,
    model: AGENT_MODELS.writer,
    maxRetries: 2,
    timeout: 180000,
  };
}
