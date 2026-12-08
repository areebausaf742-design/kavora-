/**
 * Registry views → model tool definitions.
 *
 * This is the only place that decides what a chat model is allowed to see and
 * call. Three rules keep the surface small and safe:
 *
 *  - only tools the registry classified as `read` (and that therefore need no
 *    approval) are exposed; a write/destructive tool can never be proposed, and
 *    even a proposal is re-validated by `buildPlan` before execution;
 *  - names are reduced to the `[A-Za-z0-9_-]` alphabet every provider accepts
 *    for a function name, and de-duplicated so two connections exposing the
 *    same tool stay distinguishable;
 *  - the definition carries the server-side `providerId` / `connectionId` /
 *    `toolName` next to the model-visible name so a call is resolved from
 *    fresh discovery, never from anything the model or client supplies.
 */
import type {
  PluginJsonSchema,
  PluginToolRegistryView,
  ProviderId,
} from '@/server/plugins/contracts';

/** Upper bound on tools handed to one model request. */
export const MAX_MODEL_TOOLS = 16;
/** Provider function names are limited to 64 characters. */
export const MAX_MODEL_TOOL_NAME_CHARS = 64;
const MAX_DESCRIPTION_CHARS = 512;

export interface ModelToolParameters {
  type: 'object';
  properties: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

export interface ModelTool {
  /** Model-visible function name. */
  name: string;
  description: string;
  parameters: ModelToolParameters;
  providerId: ProviderId;
  toolName: string;
  connectionId: string;
}

const PROVIDER_LABELS: Readonly<Partial<Record<ProviderId, string>>> = {
  github: 'GitHub',
  supabase: 'Supabase',
  linear: 'Linear',
  vercel: 'Vercel',
  figma: 'Figma',
  notion: 'Notion',
  slack: 'Slack',
  'generic-mcp': 'Custom MCP server',
};

function baseName(providerId: ProviderId, toolName: string): string {
  const sanitized = `plugin_${providerId}_${toolName}`
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  const fallback = `plugin_${providerId.replace(/[^A-Za-z0-9_-]+/g, '_')}`;
  return (sanitized || fallback).slice(0, MAX_MODEL_TOOL_NAME_CHARS);
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${base.slice(0, MAX_MODEL_TOOL_NAME_CHARS - 5)}_${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, MAX_MODEL_TOOL_NAME_CHARS - 5)}_${taken.size}`;
}

function describe(view: PluginToolRegistryView, description: string, label: string): string {
  const provider = PROVIDER_LABELS[view.provider.providerId] ?? view.provider.displayName;
  const body = (description || label || 'Read data from the connected account.').trim();
  return `${provider}: ${body}`.slice(0, MAX_DESCRIPTION_CHARS);
}

function toParameters(schema: {
  properties: Readonly<Record<string, PluginJsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean;
}): ModelToolParameters {
  return {
    type: 'object',
    properties: { ...schema.properties },
    ...(schema.required?.length ? { required: [...schema.required] } : {}),
    additionalProperties: schema.additionalProperties ?? false,
  };
}

/**
 * Build the model tool list for one turn. `isPluginRelevant` is supplied by the
 * caller so an ordinary chat turn stays inert (no `tools` array at all).
 */
export function toModelTools(
  views: readonly PluginToolRegistryView[],
  options: { isPluginRelevant?: boolean } = {},
): ModelTool[] {
  if (options.isPluginRelevant === false) return [];
  const taken = new Set<string>();
  const tools: ModelTool[] = [];
  for (const view of views) {
    for (const tool of view.tools) {
      if (tools.length >= MAX_MODEL_TOOLS) return tools;
      if (!tool.readOnly || tool.riskClass !== 'read' || tool.requiresApproval) continue;
      const name = uniqueName(baseName(view.provider.providerId, tool.toolName), taken);
      taken.add(name);
      tools.push({
        name,
        description: describe(view, tool.description, tool.label),
        parameters: toParameters(tool.inputSchema),
        providerId: view.provider.providerId,
        toolName: tool.toolName,
        connectionId: view.connectionId,
      });
    }
  }
  return tools;
}
