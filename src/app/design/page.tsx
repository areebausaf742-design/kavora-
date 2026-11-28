import type { Metadata } from "next"

import { DesignReview } from "@/components/design/design-review"

export const metadata: Metadata = {
  title: "Design foundation",
  description: "Kavora's design tokens and component reference.",
  robots: { index: false, follow: false },
}

export default function DesignPage() {
  return <DesignReview />
}
