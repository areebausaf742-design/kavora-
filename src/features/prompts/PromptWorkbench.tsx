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
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-4 px-5 py-4 md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/"
              className="text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              Back to workspace
            </Link>
            <span className="text-xs text-muted-foreground">
              Prompt Workbench
            </span>
          </div>
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Prompt Optimizer and Template Workbench
            </h1>
            <p className="max-w-[var(--reading-width)] text-sm text-muted-foreground">
              Grade, optimize, and launch high-precision Kavora prompts with
              reusable variables.
            </p>
          </div>
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Template categories"
            >
              {categories.map((category) => (
                <Button
                  key={category}
                  type="button"
                  size="sm"
                  variant={activeCategory === category ? "secondary" : "outline"}
                  aria-pressed={activeCategory === category}
                  onClick={() => setActiveCategory(category)}
                >
                  {category}
                </Button>
              ))}
            </div>
            <div className="flex w-full max-w-[var(--reading-width)] items-center gap-2">
              <Search
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <Input
                aria-label="Search templates"
                placeholder="Search templates"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-6 px-5 py-6 md:px-8 lg:grid lg:grid-cols-2 lg:gap-6">
        <section
          aria-label="Template library and prompt editor"
          className="flex flex-col gap-6"
        >
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold tracking-tight">
              Template library
            </h2>
            <p className="text-sm text-muted-foreground">
              Select a flagship template to load it into the editor.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {filteredTemplates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => handleSelectTemplate(template)}
                  className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface p-4 text-left hover:bg-elevated"
                >
                  <span className="text-sm font-medium">{template.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {template.description}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {template.category} · {template.recommendedModel}
                  </span>
                </button>
              ))}
            </div>
            {filteredTemplates.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No templates match your search.
              </p>
            )}
          </div>

          <Separator />

          <div className="flex flex-col gap-3">
            <Label htmlFor="prompt-editor">Prompt editor</Label>
            <Textarea
              id="prompt-editor"
              aria-label="Prompt editor"
              placeholder="Write a prompt or select a template. Use double braces for variables, for example topic."
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              rows={10}
            />
            <p className="text-xs text-muted-foreground">
              Variables use double braces. Fields appear automatically as you
              type.
            </p>
          </div>

          {variables.length > 0 && (
            <div className="flex flex-col gap-3">
              <h3 className="text-sm font-medium">Template variables</h3>
              {variables.map((name) => (
                <div key={name} className="flex flex-col gap-2">
                  <Label htmlFor={`variable-${name}`}>{name}</Label>
                  <Input
                    id={`variable-${name}`}
                    aria-label={`Value for ${name}`}
                    placeholder={`Enter value for ${name}`}
                    value={variableValues[name] ?? ""}
                    onChange={(event) =>
                      handleVariableChange(name, event.target.value)
                    }
                  />
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">Interpolated preview</h3>
            <pre className="whitespace-pre-wrap rounded-[var(--radius-md)] border border-border bg-elevated p-4 text-sm">
              {interpolated || "Your interpolated prompt will appear here."}
            </pre>
          </div>
        </section>

        <section
          aria-label="Prompt quality"
          className="flex flex-col gap-6"
        >
          <div className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5">
            <div className="flex items-end justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-lg font-semibold tracking-tight">
                  Prompt Quality Score
                </h2>
                <p className="text-sm text-muted-foreground">{report.grade}</p>
              </div>
              <p
                data-testid="prompt-quality-score"
                className="tabular-nums text-4xl font-semibold tracking-tight"
              >
                {report.overallScore}
              </p>
            </div>

            <Separator />

            <div className="flex flex-col gap-4">
              {report.dimensions.map((dimension) => (
                <div key={dimension.id} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-medium">
                      {dimension.label}
                    </span>
                    <span className="tabular-nums text-sm text-muted-foreground">
                      {dimension.score}
                    </span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-muted"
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
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Suggestions</h3>
                <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
                  {report.suggestions.map((suggestion, index) => (
                    <li key={index}>{suggestion}</li>
                  ))}
                </ul>
              </div>
            )}

            <Separator />

            <div className="flex flex-col gap-3">
              <Button
                type="button"
                onClick={handleOptimize}
                disabled={!prompt.trim()}
              >
                <Sparkles aria-hidden="true" className="size-4" />
                Optimize Prompt
              </Button>
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleCopy}
                  disabled={!prompt.trim()}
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
                  variant="outline"
                  onClick={handleLaunch}
                  disabled={!prompt.trim()}
                >
                  Launch in Workspace
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Copy copies the interpolated prompt. Launch saves it locally
                and opens the workspace.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-border bg-surface p-5">
            <h3 className="text-sm font-medium">How scoring works</h3>
            <p className="text-sm text-muted-foreground">
              Clarity rewards specific action and outcomes. Context Depth
              rewards background and audience. Constraints rewards explicit
              limits. Output Format rewards structured schemas and examples.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
