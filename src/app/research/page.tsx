import type { Metadata } from 'next';
import { ResearchStudio } from '@/features/research/ResearchStudio';

export const metadata: Metadata = {
  title: 'Deep Research & Citation Synthesis Studio',
  description:
    'Decompose a complex question, synthesize evidence, and export a cited research brief in Kavora.',
  robots: { index: false, follow: false },
};

export default function ResearchPage() {
  return <ResearchStudio />;
}
