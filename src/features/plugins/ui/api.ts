/**
 * UI-side connection gateway.
 *
 * The checked-out application does not contain the frozen provider connection
 * contract. Keep all boundary handling here and fail closed until that contract
 * is available; callers must never infer a connected account from catalog data.
 */
export async function loadPluginConnections(): Promise<never> {
  throw new Error(
    'Plugin connection status is unavailable because the provider connection API is not configured.',
  );
}

export async function beginPluginConnection(provider: string): Promise<never> {
  void provider;
  throw new Error(
    'Connecting providers is unavailable because the provider connection API is not configured.',
  );
}
