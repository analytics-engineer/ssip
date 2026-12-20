// Minimal typing for react-dom 17 (the template's @types/react is v19, which has no render()).
declare module "react-dom" {
  import type { ReactElement } from "react";

  export function render(element: ReactElement, container: Element | null): void;
}
