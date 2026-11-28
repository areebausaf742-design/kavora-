import type { Metadata } from 'next';

import { WorkflowStudio } from '@/features/workflows/WorkflowStudio';

export const metadata: Metadata = {
  title: 'Pipelines · Multi-Step Agent Workflows',
  description:
    'Kavora Pipelines composes multi-step autonomous agent workflows with per-step telemetry and a unified deliverable.',
  robots: { index: false, follow: false },
};

export default function WorkflowsPage() {
  return <WorkflowStudio />;
}
