import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {} }),
}));
import { PromptWorkbench } from "@/features/prompts/PromptWorkbench";
import {
  PROMPT_TEMPLATES,
  TEMPLATE_CATEGORIES,
  getTemplatesByCategory,
  searchTemplates,
} from "@/features/prompts/prompt-templates";
import {
  analyzePrompt,
  extractVariables,
  getGradeLabel,
  interpolatePrompt,
  optimizePrompt,
  PROMPT_STORAGE_KEY,
} from "@/lib/prompt-optimizer";

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

describe("extractVariables", () => {
  it("returns an empty list for empty or plain prompts", () => {
    expect(extractVariables("")).toEqual([]);
    expect(extractVariables("   ")).toEqual([]);
    expect(extractVariables("Write a summary")).toEqual([]);
  });

  it("extracts variables in order and removes duplicates", () => {
    expect(extractVariables("Explain {{topic}} for {{audience}} and {{topic}}")).toEqual([
      "topic",
      "audience",
    ]);
    expect(extractVariables("{{feature_name}} and {{tech_stack}}")).toEqual([
      "feature_name",
      "tech_stack",
    ]);
  });

  it("supports spaces inside braces and ignores invalid names", () => {
    expect(extractVariables("Explain {{ topic }} clearly")).toEqual(["topic"]);
    expect(extractVariables("Bad {{123}} and {{}} and {{valid_name}}")).toEqual([
      "valid_name",
    ]);
  });
});

describe("interpolatePrompt", () => {
  it("replaces known variables and keeps unknown placeholders", () => {
    expect(
      interpolatePrompt("Explain {{topic}} for {{audience}}", { topic: "AI" }),
    ).toBe("Explain AI for {{audience}}");
    expect(interpolatePrompt("Hello {{name}}", {})).toBe("Hello {{name}}");
  });

  it("handles empty templates and empty values cleanly", () => {
    expect(interpolatePrompt("", { topic: "AI" })).toBe("");
    expect(interpolatePrompt("Hello {{name}}", { name: "" })).toBe("Hello {{name}}");
    expect(interpolatePrompt("Plain text", { topic: "AI" })).toBe("Plain text");
  });

  it("replaces every occurrence of a variable", () => {
    expect(interpolatePrompt("{{topic}} and {{topic}}", { topic: "AI" })).toBe(
      "AI and AI",
    );
  });
});

describe("analyzePrompt", () => {
  it("scores an empty prompt as zero with suggestions", () => {
    const report = analyzePrompt("");
    expect(report.overallScore).toBe(0);
    expect(report.dimensions).toHaveLength(4);
    expect(report.suggestions.length).toBeGreaterThan(0);
    expect(report.grade).toBe("Needs work");
    expect(report.wordCount).toBe(0);
    expect(report.variableCount).toBe(0);
  });

  it("scores a vague short prompt lower than a structured prompt", () => {
    const weak = analyzePrompt("write code");
    const strong = analyzePrompt(PROMPT_TEMPLATES[0].template);
    expect(weak.overallScore).toBeLessThan(40);
    expect(strong.overallScore).toBeGreaterThanOrEqual(70);
    expect(strong.overallScore).toBeGreaterThan(weak.overallScore);
  });

  it("returns four dimensions with scores in range", () => {
    const report = analyzePrompt("Explain {{topic}} for {{audience}}");
    expect(report.dimensions.map((d) => d.id)).toEqual([
      "clarity",
      "context",
      "constraints",
      "format",
    ]);
    expect(report.dimensions.map((d) => d.label)).toEqual([
      "Clarity",
      "Context Depth",
      "Constraints",
      "Output Format",
    ]);
    for (const dimension of report.dimensions) {
      expect(dimension.score).toBeGreaterThanOrEqual(0);
      expect(dimension.score).toBeLessThanOrEqual(100);
    }
    expect(report.overallScore).toBeGreaterThanOrEqual(0);
    expect(report.overallScore).toBeLessThanOrEqual(100);
    expect(report.variableCount).toBe(2);
    expect(report.wordCount).toBeGreaterThan(0);
    expect(report.characterCount).toBeGreaterThan(0);
  });

  it("provides actionable suggestions for weak prompts", () => {
    const report = analyzePrompt("write something");
    expect(report.suggestions.length).toBeGreaterThan(0);
    expect(report.suggestions.join(" ").toLowerCase()).toContain("action verb");
  });

  it("labels grades consistently", () => {
    expect(getGradeLabel(0)).toBe("Needs work");
    expect(getGradeLabel(40)).toBe("Weak");
    expect(getGradeLabel(60)).toBe("Developing");
    expect(getGradeLabel(75)).toBe("Strong");
    expect(getGradeLabel(95)).toBe("Excellent");
  });
});

describe("optimizePrompt", () => {
  it("returns empty for empty input", () => {
    expect(optimizePrompt("")).toBe("");
    expect(optimizePrompt("   ")).toBe("");
  });

  it("upgrades a weak prompt into a structured prompt", () => {
    const optimized = optimizePrompt("write a function to sort users");
    expect(optimized).toContain("Role:");
    expect(optimized).toContain("Objective:");
    expect(optimized).toContain("Constraints:");
    expect(optimized).toContain("Output Schema:");
    expect(optimized).toContain("write a function to sort users");
  });

  it("preserves template variables when optimizing", () => {
    const optimized = optimizePrompt("Explain {{topic}} for {{audience}}");
    expect(optimized).toContain("{{topic}}");
    expect(optimized).toContain("{{audience}}");
    expect(extractVariables(optimized)).toEqual(["topic", "audience"]);
  });

  it("improves the quality score", () => {
    const raw = "write code for login";
    const before = analyzePrompt(raw).overallScore;
    const after = analyzePrompt(optimizePrompt(raw)).overallScore;
    expect(after).toBeGreaterThan(before);
  });

  it("leaves an already structured prompt unchanged", () => {
    const structured = PROMPT_TEMPLATES[0].template;
    expect(optimizePrompt(structured)).toBe(structured);
  });
});

describe("prompt templates", () => {
  it("provides eight templates with unique ids", () => {
    expect(PROMPT_TEMPLATES).toHaveLength(8);
    const ids = PROMPT_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(8);
  });

  it("covers engineering, architecture, review, and research", () => {
    expect(TEMPLATE_CATEGORIES).toEqual([
      "Engineering",
      "Architecture",
      "Code Review",
      "Research",
    ]);
    const categories = new Set(PROMPT_TEMPLATES.map((t) => t.category));
    expect(categories.has("Engineering")).toBe(true);
    expect(categories.has("Architecture")).toBe(true);
    expect(categories.has("Code Review")).toBe(true);
    expect(categories.has("Research")).toBe(true);
  });

  it("gives every template variables and a recommended model", () => {
    const models = new Set(["kavora", "kavora-pro", "kavora-light"]);
    for (const template of PROMPT_TEMPLATES) {
      expect(template.title.length).toBeGreaterThan(0);
      expect(template.description.length).toBeGreaterThan(0);
      expect(models.has(template.recommendedModel)).toBe(true);
      expect(template.variables.length).toBeGreaterThan(0);
      expect(extractVariables(template.template)).toEqual(template.variables);
      expect(template.template).toContain("Role:");
      expect(template.template).toContain("Objective:");
      expect(template.template).toContain("Output Schema:");
    }
  });

  it("filters templates by category and search", () => {
    expect(getTemplatesByCategory("All")).toHaveLength(8);
    expect(getTemplatesByCategory("Engineering")).toHaveLength(2);
    expect(getTemplatesByCategory("Research")).toHaveLength(2);
    expect(searchTemplates("Security")).toHaveLength(1);
    expect(searchTemplates("")).toHaveLength(8);
  });
});

describe("PromptWorkbench", () => {
  it("renders header, filters, templates, editor, and quality panel", () => {
    render(<PromptWorkbench />);
    expect(
      screen.getByRole("link", { name: /Back to workspace/ }),
    ).toHaveAttribute("href", "/");
    expect(screen.getByLabelText("Search templates")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Engineering" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Research" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Production Feature Implementation/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Prompt editor")).toBeInTheDocument();
    expect(screen.getByText("Prompt Quality Score")).toBeInTheDocument();
    expect(screen.getByTestId("prompt-quality-score")).toHaveTextContent("0");
    expect(screen.getByText("Clarity")).toBeInTheDocument();
    expect(screen.getByText("Context Depth")).toBeInTheDocument();
    expect(screen.getByText("Constraints")).toBeInTheDocument();
    expect(screen.getByText("Output Format")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Optimize Prompt/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy prompt/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Launch in Workspace/ }),
    ).toBeInTheDocument();
  });

  it("generates variable fields as the user types variables", () => {
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Prompt editor"), {
      target: { value: "Explain {{topic}} for {{audience}}" },
    });
    expect(screen.getByLabelText("Value for topic")).toBeInTheDocument();
    expect(screen.getByLabelText("Value for audience")).toBeInTheDocument();
  });

  it("updates the interpolated preview when variables are filled", () => {
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Prompt editor"), {
      target: { value: "Explain {{topic}} for {{audience}}" },
    });
    fireEvent.change(screen.getByLabelText("Value for topic"), {
      target: { value: "AI" },
    });
    expect(screen.getByText(/Explain AI/)).toBeInTheDocument();
  });

  it("loads a template into the editor when selected", () => {
    render(<PromptWorkbench />);
    fireEvent.click(
      screen.getByRole("button", { name: /Production Feature Implementation/ }),
    );
    const editor = screen.getByLabelText("Prompt editor") as HTMLTextAreaElement;
    expect(editor.value).toContain("Objective:");
    expect(editor.value).toContain("{{feature_name}}");
    expect(screen.getByLabelText("Value for feature_name")).toBeInTheDocument();
  });

  it("optimizes a weak prompt with one click", () => {
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Prompt editor"), {
      target: { value: "write code for login" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Optimize Prompt/ }));
    const editor = screen.getByLabelText("Prompt editor") as HTMLTextAreaElement;
    expect(editor.value).toContain("Role:");
    expect(editor.value).toContain("Output Schema:");
    expect(editor.value).toContain("write code for login");
  });

  it("filters templates by search query", () => {
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Search templates"), {
      target: { value: "Security" },
    });
    expect(
      screen.getByRole("button", { name: /Security and Reliability Audit/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Production Feature Implementation/ }),
    ).not.toBeInTheDocument();
  });

  it("filters templates by category pill", () => {
    render(<PromptWorkbench />);
    fireEvent.click(screen.getByRole("button", { name: "Research" }));
    expect(
      screen.getByRole("button", { name: /Competitive Landscape Brief/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Production Feature Implementation/ }),
    ).not.toBeInTheDocument();
  });

  it("copies the interpolated prompt to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Prompt editor"), {
      target: { value: "Explain {{topic}}" },
    });
    fireEvent.change(screen.getByLabelText("Value for topic"), {
      target: { value: "AI" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Copy prompt/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith("Explain AI");
    expect(screen.getByRole("button", { name: /Copied/ })).toBeInTheDocument();
  });

  it("saves the interpolated prompt to local storage on launch", () => {
    render(<PromptWorkbench />);
    fireEvent.change(screen.getByLabelText("Prompt editor"), {
      target: { value: "Explain {{topic}}" },
    });
    fireEvent.change(screen.getByLabelText("Value for topic"), {
      target: { value: "AI" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Launch in Workspace/ }));
    expect(localStorage.getItem(PROMPT_STORAGE_KEY)).toBe("Explain AI");
  });
});
