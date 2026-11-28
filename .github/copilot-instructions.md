# AI working rules

1. Stack: Next.js App Router, TypeScript strict, Tailwind CSS. No other UI framework without approval.

2. One screen or feature per task. Small, reviewable changes.

3. Always work on a branch and open a pull request. Never commit to main.

4. Never touch secrets, environment variables, billing, or the database unless the task says so.

5. Never use raw color, size, spacing, radius, duration, shadow, or z-index values in components. Use semantic utilities and tokens from `src/styles/tokens.css`.

6. Every screen must handle empty, loading, error, and offline states, and work on phone and desktop.

7. Accessibility is required: labels on all controls, visible focus, keyboard support, 4.5:1 text contrast, reduced-motion support.

8. Before finishing any task, run npm run check and fix all failures.

9. `src/styles/tokens.css` is the only source of design-token values; Tailwind mappings live in `src/app/globals.css` and must reference those tokens.
