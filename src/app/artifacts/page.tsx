import type { Metadata } from 'next';
import { ArtifactGallery } from '@/features/artifacts/ArtifactGallery';

export const metadata: Metadata = {
  title: 'Artifacts',
  description:
    'Kavora artifact library and version diff studio for code, architecture specs, and schemas.',
};

export default function ArtifactsPage() {
  return <ArtifactGallery />;
}
