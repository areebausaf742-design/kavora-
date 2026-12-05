export type PersonalizationProfile = {
  memoryEnabled: boolean;
  customInstructions: string;
  responseStyle: 'concise' | 'balanced' | 'detailed';
  preferredLanguage?: string;
};

export function sanitizePersonalization(input: Partial<PersonalizationProfile>): PersonalizationProfile {
  return {
    memoryEnabled: input.memoryEnabled ?? true,
    customInstructions: (input.customInstructions ?? '').trim().slice(0, 8_000),
    responseStyle: ['concise', 'balanced', 'detailed'].includes(input.responseStyle ?? '')
      ? input.responseStyle!
      : 'balanced',
    preferredLanguage: input.preferredLanguage?.trim().slice(0, 50) || undefined,
  };
}

export function buildPersonalizedInstruction(profile: PersonalizationProfile) {
  const parts = [`Response style: ${profile.responseStyle}.`];
  if (profile.preferredLanguage) parts.push(`Preferred language: ${profile.preferredLanguage}.`);
  if (profile.customInstructions) parts.push(profile.customInstructions);
  if (!profile.memoryEnabled) parts.push('Do not use saved memory for this response.');
  return parts.join('\n');
}
