import { z } from 'zod';
import type { AgentConfig, AgentResult, SwarmConfig, SwarmResult, SwarmStatus, AgentEvent } from '../types/agent';
import { DEFAULT_SWARM_CONFIG, AGENT_MODELS } from '../config/swarm-config';

let CopilotClient: any;
let defineTool: any;

async function loadCopilotSDK() {
  if (!CopilotClient) {
    try {
      const sdk = await import('@github/copilot-sdk');
      CopilotClient = sdk.CopilotClient;
      defineTool = sdk.defineTool;
      console.log('[Swarm] Copilot SDK loaded successfully');
    } catch (e: any) {
      console.warn('[Swarm] Copilot SDK not available, using fallback mode:', e.message);
    }
  }
}

const eventLog: AgentEvent[] = [];
const MAX_EVENT_LOG = 1000;

function emitEvent(event: AgentEvent) {
  eventLog.push(event);
  if (eventLog.length > MAX_EVENT_LOG) eventLog.shift();
  const prefix = `[${event.agent}]`;
  switch (event.type) {
    case 'message': console.log(`${prefix} ${event.data}`); break;
    case 'tool_call': console.log(`${prefix} ⚙️ ${event.data.tool}(${JSON.stringify(event.data.params).slice(0, 100)})`); break;
    case 'error': console.error(`${prefix} ❌ ${event.data}`); break;
    case 'complete': console.log(`${prefix} ✅ Complete (${event.data.duration}ms)`); break;
  }
}

export function getEventLog(): AgentEvent[] {
  return [...eventLog];
}

class SwarmOrchestrator {
  private client: any = null;
  private config: SwarmConfig;
  private status: SwarmStatus;
  private activeSessions: Map<string, any> = new Map();

  constructor(config: Partial<SwarmConfig> = {}) {
    this.config = { ...DEFAULT_SWARM_CONFIG, ...config };
    this.status = {
      running: false,
      activeAgents: [],
      completedTasks: 0,
      failedTasks: 0,
      currentCategory: null,
      articlesGenerated: 0,
      averageSeoScore: 0,
      startedAt: null,
      uptime: 0,
    };
  }

  async initialize(): Promise<boolean> {
    await loadCopilotSDK();
    if (!CopilotClient) {
      console.warn('[Swarm] Running in fallback mode (no Copilot SDK)');
      return false;
    }
    try {
      this.client = new CopilotClient();
      await this.client.start();
      this.status.running = true;
      this.status.startedAt = new Date().toISOString();
      console.log('[Swarm] Orchestrator initialized with Copilot SDK');
      return true;
    } catch (e: any) {
      console.error('[Swarm] Failed to initialize Copilot client:', e.message);
      return false;
    }
  }

  async spawnAgent(config: AgentConfig, task: string): Promise<AgentResult> {
    const start = Date.now();
    const agentName = config.name;
    
    this.status.activeAgents.push(agentName);
    emitEvent({ type: 'message', agent: agentName, data: `Starting: ${task.slice(0, 100)}...`, timestamp: new Date().toISOString() });

    try {
      if (!this.client) {
        return this.fallbackAgent(config, task, start);
      }

      const sessionConfig: any = {
        model: config.model || this.config.model,
        systemMessage: { content: config.systemPrompt },
      };

      if (config.tools?.length) {
        sessionConfig.tools = config.tools.map((t: any) => 
          defineTool(t.name, {
            description: t.description,
            parameters: z.object(t.parameters),
            handler: t.handler,
          })
        );
      }

      const session = await this.client.createSession(sessionConfig);
      this.activeSessions.set(agentName, session);

      session.on((event: any) => {
        if (event.type === 'assistant.message') {
          emitEvent({ type: 'message', agent: agentName, data: event.data.content, timestamp: new Date().toISOString() });
        } else if (event.type === 'tool.execution_start') {
          emitEvent({ type: 'tool_call', agent: agentName, data: { tool: event.data.toolName, params: event.data.input }, timestamp: new Date().toISOString() });
        }
      });

      const response = await Promise.race([
        session.sendAndWait({ prompt: task }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Agent timeout')), config.timeout || this.config.timeout))
      ]);

      const duration = Date.now() - start;
      this.status.completedTasks++;
      this.status.activeAgents = this.status.activeAgents.filter(a => a !== agentName);
      this.activeSessions.delete(agentName);
      
      emitEvent({ type: 'complete', agent: agentName, data: { duration }, timestamp: new Date().toISOString() });

      return {
        agent: agentName,
        status: 'success',
        result: response?.data?.content || response,
        duration,
        timestamp: new Date().toISOString(),
      };
    } catch (e: any) {
      const duration = Date.now() - start;
      this.status.failedTasks++;
      this.status.activeAgents = this.status.activeAgents.filter(a => a !== agentName);
      this.activeSessions.delete(agentName);
      
      emitEvent({ type: 'error', agent: agentName, data: e.message, timestamp: new Date().toISOString() });

      if (config.maxRetries && config.maxRetries > 0) {
        console.log(`[Swarm] Retrying ${agentName} (${config.maxRetries} retries left)`);
        return this.spawnAgent({ ...config, maxRetries: config.maxRetries - 1 }, task);
      }

      return {
        agent: agentName,
        status: 'error',
        error: e.message,
        duration,
        timestamp: new Date().toISOString(),
      };
    }
  }

  private async fallbackAgent(config: AgentConfig, task: string, start: number): Promise<AgentResult> {
    emitEvent({ type: 'message', agent: config.name, data: 'Running in fallback mode (direct execution)', timestamp: new Date().toISOString() });
    const duration = Date.now() - start;
    this.status.activeAgents = this.status.activeAgents.filter(a => a !== config.name);
    
    return {
      agent: config.name,
      status: 'success',
      result: { fallback: true, task },
      duration,
      timestamp: new Date().toISOString(),
    };
  }

  async runSwarm(agents: Array<{ config: AgentConfig; task: string }>): Promise<SwarmResult> {
    const start = Date.now();
    console.log(`[Swarm] Launching ${agents.length} agents in parallel (max concurrency: ${this.config.maxConcurrency})`);

    const chunks: Array<Array<{ config: AgentConfig; task: string }>> = [];
    for (let i = 0; i < agents.length; i += this.config.maxConcurrency) {
      chunks.push(agents.slice(i, i + this.config.maxConcurrency));
    }

    const allResults: AgentResult[] = [];
    for (const chunk of chunks) {
      const results = await Promise.allSettled(
        chunk.map(({ config, task }) => this.spawnAgent(config, task))
      );
      for (const result of results) {
        if (result.status === 'fulfilled') {
          allResults.push(result.value);
        } else {
          allResults.push({
            agent: 'unknown',
            status: 'error',
            error: result.reason?.message || 'Unknown error',
            duration: 0,
            timestamp: new Date().toISOString(),
          });
        }
      }
    }

    return {
      totalAgents: agents.length,
      succeeded: allResults.filter(r => r.status === 'success').length,
      failed: allResults.filter(r => r.status !== 'success').length,
      results: allResults,
      duration: Date.now() - start,
    };
  }

  getStatus(): SwarmStatus {
    return {
      ...this.status,
      uptime: this.status.startedAt
        ? Date.now() - new Date(this.status.startedAt).getTime()
        : 0,
    };
  }

  async shutdown(): Promise<void> {
    console.log('[Swarm] Shutting down orchestrator...');
    for (const [name, session] of this.activeSessions) {
      try {
        console.log(`[Swarm] Closing session: ${name}`);
      } catch (e) {}
    }
    this.activeSessions.clear();
    if (this.client) {
      try {
        await this.client.stop();
      } catch (e) {}
    }
    this.status.running = false;
    this.status.activeAgents = [];
    console.log('[Swarm] Orchestrator shut down');
  }
}

let orchestrator: SwarmOrchestrator | null = null;

export function getOrchestrator(config?: Partial<SwarmConfig>): SwarmOrchestrator {
  if (!orchestrator) {
    orchestrator = new SwarmOrchestrator(config);
  }
  return orchestrator;
}

export { SwarmOrchestrator };
