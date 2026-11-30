import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppearanceSection } from '@/features/settings/sections/AppearanceSection';
import { ChatSection } from '@/features/settings/sections/ChatSection';
import { PersonalizeSection } from '@/features/settings/sections/PersonalizeSection';
import { DataControlsSection } from '@/components/settings/DataControlsSection';
import { PrivacySection } from '@/components/settings/PrivacySection';
import { AboutSection } from '@/features/settings/sections/AboutSection';
import { ProfileSection } from '@/features/settings/sections/ProfileSection';
import { PlanSection } from '@/features/settings/sections/PlanSection';
import { VoiceSection } from '@/features/settings/sections/VoiceSection';
import pkg from '../../../../package.json';

const SECTIONS = {
  appearance: { title: 'Appearance', render: () => <AppearanceSection /> },
  chat: { title: 'Thinking and search', render: () => <ChatSection /> },
  personalize: { title: 'Personalize Kavora', render: () => <PersonalizeSection /> },
  voice: { title: 'Voice', render: () => <VoiceSection /> },
  data: { title: 'Data controls', render: () => <DataControlsSection /> },
  privacy: { title: 'Privacy', render: () => <PrivacySection /> },
  about: { title: 'About and help', render: () => <AboutSection version={pkg.version} /> },
  profile: { title: 'Profile', render: () => <ProfileSection /> },
  plan: { title: 'Plan and usage', render: () => <PlanSection /> },
} as const;

type SectionSlug = keyof typeof SECTIONS;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string }>;
}): Promise<Metadata> {
  const { section } = await params;
  const entry = SECTIONS[section as SectionSlug];
  return {
    title: entry ? entry.title : 'Settings',
    robots: { index: false, follow: false },
  };
}

export default async function SettingsSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const entry = SECTIONS[section as SectionSlug];
  if (!entry) notFound();
  return entry.render();
}
