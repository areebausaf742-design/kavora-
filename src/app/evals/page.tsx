import type { Metadata } from 'next';

import { EvalStudio } from '@/features/evals/EvalStudio';

export const metadata: Metadata = {
  title: 'Eval Studio · Automated AI Evaluation & Guardrail Suite',
  description:
    'Run deterministic AI evaluations, guardrail assertions, latency percentiles, and token budget audits across Kavora models.',
  robots: { index: false, follow: false },
};

export default function EvalsPage() {
  return <EvalStudio />;
}
