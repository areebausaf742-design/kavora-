import type { Metadata } from "next";

import { MemoryVault } from "@/features/memory/MemoryVault";

export const metadata: Metadata = {
  title: "Memory · Context & Knowledge Vault",
  description: "Kavora knowledge vault and context memory studio.",
  robots: { index: false, follow: false },
};

export default function MemoryPage() {
  return <MemoryVault />;
}
