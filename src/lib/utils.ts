export { cn } from "cn";

export function isTabletViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(min-width: 768px) and (max-width: 1199px)").matches
  );
}
