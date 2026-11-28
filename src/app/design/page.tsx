import type { Metadata } from "next"

import { DesignReview } from "@/components/design/design-review"

export const metadata: Metadata = {
  title: "Design foundation",
  description: "Kavora's design tokens and component reference.",
  robots: { index: false, follow: false },
}

export default function DesignPage() {
  return (
    <div className="min-h-screen bg-background [&>main>header]:border-b [&>main>header]:border-border/70 [&>main>div]:gap-10 [&>main>div]:py-10 md:[&>main>div]:gap-12 md:[&>main>div]:py-14">
      <DesignReview />
    </div>
  )
}
