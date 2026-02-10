export interface AgentConfig {
  name: string;
  role: string;
  systemPrompt: string;
  model: string;
  tools?: AgentTool[];
  maxRetries?: number;
  timeout?: number;
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, any>;
  handler: (params: any) => Promise<any>;
}

export interface AgentResult {
  agent: string;
  status: 'success' | 'error' | 'timeout';
  result?: any;
  error?: string;
  duration: number;
  timestamp: string;
}

export interface SwarmConfig {
  maxConcurrency: number;
  retryOnFailure: boolean;
  timeout: number;
  model: string;
}

export interface SwarmResult {
  totalAgents: number;
  succeeded: number;
  failed: number;
  results: AgentResult[];
  duration: number;
}

export interface KeywordTask {
  keyword: string;
  slug: string;
  category: string;
  categorySlug: string;
  priority: 'high' | 'medium' | 'low';
  searchVolume?: number;
}

export interface ArticleResult {
  keyword: string;
  slug: string;
  url: string;
  seoScore: number;
  title: string;
  deployed: boolean;
  pageSpeedScore?: number;
}

export interface CategoryDiscovery {
  niche: string;
  slug: string;
  keywords: string[];
  rationale: string;
  estimatedVolume: number;
}

export type AgentEvent = {
  type: 'message' | 'tool_call' | 'error' | 'complete';
  agent: string;
  data: any;
  timestamp: string;
};

export interface SwarmStatus {
  running: boolean;
  activeAgents: string[];
  completedTasks: number;
  failedTasks: number;
  currentCategory: string | null;
  articlesGenerated: number;
  averageSeoScore: number;
  startedAt: string | null;
  uptime: number;
}
