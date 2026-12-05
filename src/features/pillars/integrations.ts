export const INTEGRATION_PROVIDERS = ['make', 'google', 'notion', 'workflow'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export type IntegrationConnection = {
  id: string;
  provider: IntegrationProvider;
  label: string;
  enabled: boolean;
  config: Record<string, string>;
};

export function redactIntegration(connection: IntegrationConnection) {
  const safeConfig = Object.fromEntries(
    Object.entries(connection.config).filter(([key]) => !/(token|secret|password|api.?key)/i.test(key)),
  );
  return { ...connection, config: safeConfig };
}

export function validateWebhookUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:') throw new Error('Webhook URLs must use HTTPS');
  if (['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(url.hostname)) {
    throw new Error('Private webhook hosts are not allowed');
  }
  return url.toString();
}

export function integrationDisplayName(provider: IntegrationProvider) {
  return { make: 'Make.com', google: 'Google', notion: 'Notion', workflow: 'External workflow' }[
    provider
  ];
}
