"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Copy, Search, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  analyzePrompt,
  extractVariables,
  interpolatePrompt,
  optimizePrompt,
  PROMPT_STORAGE_KEY,
} from "@/lib/prompt-optimizer";
import {
  PROMPT_TEMPLATES,
  TEMPLATE_CATEGORIES,
} from "@/features/prompts/prompt-templates";

export function PromptWorkbench() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [copied, setCopied] = useState(false);

  const variables = useMemo(() => extractVariables(prompt), [prompt]);
  const report = useMemo(() => analyzePrompt(prompt), [prompt]);
  const interpolated = useMemo(
    () => interpolatePrompt(prompt, variableValues),
    [prompt, variableValues],
  );

  const filteredTemplates = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return PROMPT_TEMPLATES.filter((template) => {
      const matchesCategory =
        activeCategory === "All" || template.category === activeCategory;
      if (!matchesCategory) return false;
      if (!query) return true;
      return (
        template.title.toLowerCase().includes(query) ||
        template.description.toLowerCase().includes(query) ||
        template.category.toLowerCase().includes(query)
      );
    });
  }, [searchQuery, activeCategory]);

  const handleSelectTemplate = (
    template: (typeof PROMPT_TEMPLATES)[number],
  ) => {
    setPrompt(template.template);
    setVariableValues({});
    setCopied(false);
  };

  const handleVariableChange = (name: string, value: string) => {
    setVariableValues((prev) => ({ ...prev, [name]: value }));
  };

  const handleOptimize = () => {
    if (!prompt.trim()) return;
    setPrompt(optimizePrompt(prompt));
    setCopied(false);
  };

  const handleCopy = async () => {
    const textToCopy = interpolated || prompt;
    try {
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(textToCopy);
      }
    } catch {
      // clipboard unavailable in this environment
    }
    setCopied(true);
  };

  const handleLaunch = () => {
    const textToSave = interpolated || prompt;
    try {
      localStorage.setItem(PROMPT_STORAGE_KEY, textToSave);
    } catch {
      // storage unavailable in this environment
    }
    try {
      router.push("/");
    } catch {
      // navigation unavailable in this environment
    }
  };

  const categories = ["All", ...TEMPLATE_CATEGORIES];

  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/60 bg-background">
        <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-4 px-5 py-5 md:px-8">
          <div className="flex items-center">
            <Link
              href="/"
              aria-label="Back to workspace"
              className="text-xs text-muted-foreground transition hover:text-foreground"
            >
              ← Workspace
            </Link>
          </div>

          <h1 className="text-xl font-semibold tracking-tight">
            Prompt Workbench
          </h1>

          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Template categories"
            >
              {categories.map((category) => (
                <Button
                  key={category}
                  type="button"
                  size="sm"
                  variant={activeCategory === category ? "secondary" : "ghost"}
                  aria-pressed={activeCategory === category}
                  onClick={() => setActiveCategory(category)}
                >
                  {category}
                </Button>
              ))}
            </div>
            <div className="relative w-full md:w-72">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-3 my-auto size-4 text-muted-foreground"
              />
              <Input
                aria-label="Search templates"
                placeholder="Search templates"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="pl-9"
              />
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-8 px-5 py-8 md:px-8 lg:grid lg:grid-cols-2 lg:gap-8 lg:items-start">
        <section
          aria-label="Template library and prompt editor"
          className="flex flex-col gap-7"
        >
          <div className="flex flex-col gap-3">
            <h2 className="text-xs font-medium text-muted-foreground">
              Templates
            </h2>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {filteredTemplates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => handleSelectTemplate(template)}
                  className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-border/60 bg-surface p-3.5 text-left transition hover:bg-elevated"
                >
                  <span className="text-sm font-medium text-foreground">
                    {template.title}
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {template.description}
                  </span>
                  <span className="pt-0.5 text-xs text-muted-foreground">
                    {template.category} · {template.recommendedModel}
                  </span>
                </button>
              ))}
            </div>
            {filteredTemplates.length === 0 && (
              <p className="py-4 text-sm text-muted-foreground">
                No templates match your search.
              </p>
            )}
          </div>

          <Separator className="bg-border/60" />

          <div className="flex flex-col gap-2.5">
            <Label
              htmlFor="prompt-editor"
              className="text-xs text-muted-foreground"
            >
              Prompt editor
            </Label>
            <Textarea
              id="prompt-editor"
              aria-label="Prompt editor"
              placeholder="Write a prompt or select a template. Use double braces for variables, e.g. {{topic}}."
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              rows={10}
              className="border-border/60"
            />
          </div>

          {variables.length > 0 && (
            <div className="flex flex-col gap-3">
              <h3 className="text-xs font-medium text-muted-foreground">
                Variables
              </h3>
              {variables.map((name) => (
                <div key={name} className="flex flex-col gap-1.5">
                  <Label
                    htmlFor={`variable-${name}`}
                    className="font-mono text-xs text-muted-foreground"
                  >
                    {name}
                  </Label>
                  <Input
                    id={`variable-${name}`}
                    aria-label={`Value for ${name}`}
                    placeholder={`Enter value for ${name}`}
                    value={variableValues[name] ?? ""}
                    onChange={(event) =>
                      handleVariableChange(name, event.target.value)
                    }
                    className="border-border/60"
                  />
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-2.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              Interpolated preview
            </h3>
            <pre className="whitespace-pre-wrap rounded-[var(--radius-md)] border border-border/60 bg-surface p-4 text-sm leading-relaxed text-foreground">
              {interpolated || "Your interpolated prompt will appear here."}
            </pre>
          </div>
        </section>

        <section
          aria-label="Prompt quality"
          className="flex flex-col gap-6"
        >
          <div className="flex flex-col gap-5 rounded-[var(--radius-lg)] border border-border/60 bg-surface p-6">
            <div className="flex items-baseline justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium text-foreground">
                  Prompt Quality Score
                </h2>
                <p className="text-xs text-muted-foreground">{report.grade}</p>
              </div>
              <p
                data-testid="prompt-quality-score"
                className="tabular-nums text-3xl font-semibold tracking-tight"
              >
                {report.overallScore}
              </p>
            </div>

            <Separator className="bg-border/60" />

            <div className="flex flex-col gap-4">
              {report.dimensions.map((dimension) => (
                <div key={dimension.id} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-muted-foreground">
                      {dimension.label}
                    </span>
                    <span className="tabular-nums text-xs text-foreground">
                      {dimension.score}
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-elevated"
                    role="progressbar"
                    aria-label={`${dimension.label} score`}
                    aria-valuenow={dimension.score}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${dimension.score}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {report.suggestions.length > 0 && (
              <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
                <h3 className="text-xs font-medium text-muted-foreground">
                  Suggestions
                </h3>
                <ul className="flex list-disc flex-col gap-1.5 pl-4 text-xs leading-relaxed text-muted-foreground">
                  {report.suggestions.map((suggestion, index) => (
                    <li key={index}>{suggestion}</li>
                  ))}
                </ul>
              </div>
            )}

            <Separator className="bg-border/60" />

            <div className="flex flex-col gap-2.5">
              <Button
                type="button"
                onClick={handleOptimize}
                disabled={!prompt.trim()}
              >
                <Sparkles aria-hidden="true" className="size-4" />
                Optimize Prompt
              </Button>
              <div className="flex flex-col gap-2.5 sm:flex-row">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleCopy}
                  disabled={!prompt.trim()}
                  className="flex-1"
                >
                  {copied ? (
                    <Check aria-hidden="true" className="size-4" />
                  ) : (
                    <Copy aria-hidden="true" className="size-4" />
                  )}
                  {copied ? "Copied" : "Copy prompt"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleLaunch}
                  disabled={!prompt.trim()}
                  className="flex-1 border border-border/60"
                >
                  Launch in Workspace
                </Button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
