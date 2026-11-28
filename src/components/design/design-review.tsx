"use client"

import { useState } from "react"
import type { ReactNode } from "react"
import { Check, ChevronDown, Copy } from "lucide-react"
import { toast } from "sonner"

import { ThemeToggle } from "@/components/layout/theme-toggle"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const palette = [
  { name: "Background", token: "--bg" },
  { name: "Surface", token: "--surface" },
  { name: "Elevated", token: "--elevated" },
  { name: "Border", token: "--border" },
  { name: "Text", token: "--text" },
  { name: "Muted text", token: "--text-muted" },
  { name: "Accent", token: "--accent" },
  { name: "Accent hover", token: "--accent-hover" },
  { name: "Accent foreground", token: "--accent-contrast" },
  { name: "Danger", token: "--danger" },
  { name: "Success", token: "--success" },
  { name: "Warning", token: "--warning" },
]

const spacingTokens = ["--space-hairline", "--space-1", "--space-2", "--space-3", "--space-4", "--space-5", "--space-6", "--space-8", "--space-10", "--space-11", "--space-12", "--space-16", "--space-20", "--space-24"]
const layoutTokens = ["--control-target", "--reading-width", "--page-max-width", "--tooltip-max-width", "--dialog-max-width"]
const typeTokens = [
  { token: "--font-size-xs", className: "text-xs" },
  { token: "--font-size-sm", className: "text-sm" },
  { token: "--font-size-base", className: "text-base" },
  { token: "--font-size-lg", className: "text-lg" },
  { token: "--font-size-xl", className: "text-xl" },
  { token: "--font-size-2xl", className: "text-2xl" },
  { token: "--font-size-3xl", className: "text-3xl" },
  { token: "--font-size-4xl", className: "text-4xl" },
]
const interactionTokens = [
  ["--duration-fast", "Quick control response"],
  ["--duration-skeleton", "Loading placeholder rhythm"],
  ["--duration-spin", "Progress indicator rhythm"],
  ["--ease-standard", "Natural deceleration"],
  ["--focus-ring", "Visible keyboard focus"],
  ["--focus-ring-danger", "Invalid control focus"],
] as const

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section aria-labelledby={title.toLowerCase().replaceAll(" ", "-")} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 id={title.toLowerCase().replaceAll(" ", "-")} className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="max-w-[var(--reading-width)] text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  )
}

function TypeScale() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {typeTokens.map(({ token, className }) => (
          <div key={token} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface p-3">
            <span className={`${className} font-medium`}>Aa</span>
            <code className="truncate font-mono text-xs text-muted-foreground">{token}</code>
          </div>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">Body uses <code className="font-mono text-xs">--line-height-body</code>; headings use <code className="font-mono text-xs">--line-height-heading</code>. Tracking is defined by <code className="font-mono text-xs">--letter-spacing-tight</code> and <code className="font-mono text-xs">--tracking-wide</code>.</p>
    </div>
  )
}

function LayoutScale() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {layoutTokens.map((token) => (
        <div key={token} className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-surface p-4">
          <code className="truncate font-mono text-xs text-muted-foreground">{token}</code>
          <span className="block h-2 rounded-[var(--radius-sm)] bg-accent" style={{ width: `var(${token})`, maxWidth: "100%" }} />
        </div>
      ))}
    </div>
  )
}

function Swatch({ name, token }: { name: string; token: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-[var(--radius-md)] border border-border bg-surface p-3">
      <span aria-hidden="true" className="size-10 shrink-0 rounded-[var(--radius-sm)] border border-border" style={{ backgroundColor: `var(${token})` }} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
        <code className="font-mono text-xs text-muted-foreground">{token}</code>
      </span>
    </div>
  )
}

function SpacingScale() {
  return (
    <div className="flex flex-col gap-3">
      {spacingTokens.map((token) => (
        <div key={token} className="grid grid-cols-[var(--space-16)_1fr] items-center gap-3">
          <code className="font-mono text-xs text-muted-foreground">{token}</code>
          <span className="block h-3 rounded-[var(--radius-sm)] bg-accent" style={{ width: `var(${token})` }} />
        </div>
      ))}
    </div>
  )
}

function ElevationTokens() {
  const shadows = ["--shadow-sm", "--shadow-md", "--shadow-lg"]
  const layers = ["--z-base", "--z-sticky", "--z-overlay", "--z-modal", "--z-toast"]
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Shadows</h3>
        <div className="grid grid-cols-3 gap-3">
          {shadows.map((token) => <div key={token} className="flex min-h-20 items-end rounded-[var(--radius-md)] border border-border bg-elevated p-3 text-xs text-muted-foreground" style={{ boxShadow: `var(${token})` }}>{token}</div>)}
        </div>
      </div>
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Layer scale</h3>
        <div className="flex flex-wrap gap-2">
          {layers.map((token) => <code key={token} className="rounded-[var(--radius-sm)] border border-border bg-elevated px-3 py-2 font-mono text-xs">{token}</code>)}
        </div>
      </div>
    </div>
  )
}

function ComponentExamples() {
  const [email, setEmail] = useState("")
  const [message, setMessage] = useState("")
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Buttons</h3>
        <div className="flex flex-wrap items-center gap-3">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Danger</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg">Large</Button>
          <Button variant="secondary" size="icon" aria-label="Confirm"><Check aria-hidden="true" /></Button>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-4">
          <h3 className="text-sm font-medium">Form controls</h3>
          <div className="flex flex-col gap-2">
            <Label htmlFor="review-email">Email address</Label>
            <Input id="review-email" type="email" placeholder="name@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />
            <p className="text-xs text-muted-foreground">We&apos;ll only use this for your account.</p>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="review-message">Message</Label>
            <Textarea id="review-message" placeholder="Share a note" value={message} onChange={(event) => setMessage(event.target.value)} />
          </div>
          <Input aria-label="Disabled example" disabled placeholder="Disabled field" />
          <Textarea aria-label="Disabled message" disabled placeholder="Disabled text area" />
          <div className="flex flex-col gap-2">
            <Label htmlFor="review-invalid">Invalid state</Label>
            <Input id="review-invalid" aria-invalid="true" aria-describedby="review-invalid-message" defaultValue="not-an-email" />
            <p id="review-invalid-message" className="text-xs text-danger">Enter a valid email address.</p>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <h3 className="text-sm font-medium">Selection & overlays</h3>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="secondary" />}>Actions <ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => toast.success("Action selected")}>Save draft</DropdownMenuItem>
              <DropdownMenuItem onClick={() => toast.message("More actions coming soon")}>Duplicate</DropdownMenuItem>
              <DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex flex-wrap gap-3">
            <Dialog>
              <DialogTrigger render={<Button variant="secondary" />}>Open dialog</DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Preview dialog</DialogTitle>
                  <DialogDescription>This is a token-backed dialog surface with keyboard dismissal and focus management.</DialogDescription>
                </DialogHeader>
              </DialogContent>
            </Dialog>
            <Tooltip>
              <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="Copy sample text" onClick={() => toast.success("Copied") }><Copy aria-hidden="true" /></Button>} />
              <TooltipContent>Copy sample text</TooltipContent>
            </Tooltip>
            <Button variant="ghost" onClick={() => toast.success("Saved successfully")}>Show toast</Button>
          </div>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Scrollable content</h3>
          <ScrollArea className="h-40 rounded-[var(--radius-md)] border border-border bg-background p-4">
            <ul aria-label="Scrollable sample list" className="flex flex-col gap-3">
              {Array.from({ length: 8 }, (_, index) => <li key={index} className="text-sm text-muted-foreground">Reference row {index + 1}</li>)}
            </ul>
          </ScrollArea>
        </div>
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Loading placeholders</h3>
          <div className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-background p-4">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
      </div>
    </div>
  )
}

export function DesignReview() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-[var(--z-sticky)] bg-background">
        <div className="mx-auto flex max-w-[var(--page-max-width)] flex-wrap items-center justify-between gap-4 px-5 py-4 md:px-8">
          <a className="flex items-center gap-3 text-sm font-semibold tracking-tight" href="#top" aria-label="Kavora design foundation home">
            <span aria-hidden="true" className="grid size-8 place-items-center rounded-[var(--radius-md)] bg-accent text-sm font-bold text-primary-foreground">K</span>
            Kavora <span className="font-normal text-muted-foreground">/ foundation</span>
          </a>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <span className="hidden items-center gap-2 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground sm:inline-flex"><span aria-hidden="true" className="size-2 rounded-full bg-accent" /> v1.0</span>
          </div>
        </div>
      </header>

      <div id="top" className="mx-auto flex max-w-[var(--page-max-width)] flex-col gap-12 px-5 py-12 md:px-8 md:py-16">
        <section aria-labelledby="page-title" className="flex flex-col gap-5">
          <p className="text-xs font-medium uppercase tracking-[var(--tracking-wide)] text-accent">Design system · foundations</p>
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex flex-col gap-3">
              <h1 id="page-title" className="text-3xl font-semibold tracking-tight md:text-4xl">A calm system for clear work.</h1>
              <p className="max-w-[var(--reading-width)] text-base text-muted-foreground">A compact reference for Kavora&apos;s visual language, components, and interaction states.</p>
            </div>
            <p className="font-mono text-xs text-muted-foreground">Foundation / 01</p>
          </div>
        </section>

        <Separator />

        <Section title="Color" description="Semantic tokens adapt across dark and light themes. Warm Obsidian and Editorial Alabaster. Quiet stone surfaces frame high-contrast monochrome actions; color is reserved for semantic status.">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {palette.map((color) => <Swatch key={color.token} {...color} />)}
          </div>
        </Section>

        <Section title="Type" description="Inter and JetBrains Mono use the complete eight-step type scale with tokenized body and heading line heights.">
          <TypeScale />
          <div className="grid gap-6 rounded-[var(--radius-lg)] border border-border bg-surface p-5 md:grid-cols-2 md:p-8">
            <div className="flex flex-col gap-4">
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Interface / Inter</p>
              <p className="text-4xl font-semibold tracking-tight">Clear by design.</p>
              <p className="text-2xl font-medium">A deliberate hierarchy.</p>
              <p className="text-base">Body copy prioritizes legibility with a comfortable line-height and restrained measure.</p>
              <p className="text-sm text-muted-foreground">Secondary text remains distinct without competing for attention.</p>
              <p className="text-xs text-muted-foreground">Caption / meta information</p>
            </div>
            <div className="flex flex-col gap-4 rounded-[var(--radius-md)] bg-background p-5">
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Code / JetBrains Mono</p>
              <p className="font-mono text-sm">const rhythm = &quot;measured&quot;</p>
              <p className="font-mono text-xs text-muted-foreground">--accent · --space-4 · --radius-md</p>
              <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-border bg-elevated p-4 font-mono text-xs text-muted-foreground"><code>{"{\n  \"theme\": \"adaptive\",\n  \"contrast\": \"accessible\"\n}"}</code></pre>
            </div>
          </div>
        </Section>

        <Section title="Spacing" description="A consistent scale keeps layouts composed from compact controls to broad page gutters.">
          <div className="max-w-[var(--reading-width)] rounded-[var(--radius-lg)] border border-border bg-surface p-5 md:p-8"><SpacingScale /></div>
        </Section>

        <Section title="Layout" description="Reading measure, touch targets, and overlays share a small set of named dimensions.">
          <LayoutScale />
        </Section>

        <Section title="Shape & elevation" description="Soft, restrained corners and low-contrast shadows establish hierarchy without decorative glow.">
          <div className="flex flex-wrap items-center gap-4">
            <div className="grid min-h-24 min-w-36 place-items-center rounded-[var(--radius-sm)] border border-border bg-surface text-xs text-muted-foreground"><code>--radius-sm</code></div>
            <div className="grid min-h-24 min-w-36 place-items-center rounded-[var(--radius-md)] border border-border bg-surface text-xs text-muted-foreground"><code>--radius-md</code></div>
            <div className="grid min-h-24 min-w-36 place-items-center rounded-[var(--radius-lg)] border border-border bg-surface text-xs text-muted-foreground"><code>--radius-lg</code></div>
          </div>
          <ElevationTokens />
        </Section>

        <Section title="Components" description="Core interaction patterns share the same semantic surfaces, focus treatment, and concise feedback.">
          <div className="rounded-[var(--radius-lg)] border border-border bg-surface p-5 md:p-8"><ComponentExamples /></div>
        </Section>

        <Section title="Interaction" description="Motion stays brief and purposeful, with reduced-motion preferences respected throughout.">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {interactionTokens.map(([token, description]) => (
              <div key={token} className="rounded-[var(--radius-md)] border border-border bg-surface p-4">
                <p className="font-mono text-xs text-accent">{token}</p>
                <p className="mt-2 text-sm text-muted-foreground">{description}</p>
              </div>
            ))}
          </div>
        </Section>

        <footer className="flex flex-col gap-4 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <p>Kavora foundation · built from semantic design tokens</p>
          <div className="flex items-center gap-4 font-mono">
            <span>Accessible contrast</span>
            <span>Reduced motion</span>
            <span>Responsive by default</span>
          </div>
        </footer>
      </div>
    </main>
  )
}
