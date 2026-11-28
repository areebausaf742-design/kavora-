import type { Metadata } from "next";
import { PromptWorkbench } from "@/features/prompts/PromptWorkbench";

export const metadata: Metadata = {
  title: "Prompt Workbench",
  description:
    "Grade, optimize, and launch high-precision Kavora prompts with reusable variables.",
};

export default function PromptsPage() {
  return <PromptWorkbench />;
}
