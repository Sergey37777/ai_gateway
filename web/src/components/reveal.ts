const FLASH_MS = 1600;

/** Прокручивает к элементу и ненадолго подсвечивает его. */
export function reveal(element: Element, behavior: ScrollBehavior = "auto"): void {
  // в jsdom scrollIntoView нет
  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ behavior, block: "center" });
  }
  element.classList.add("reveal");
  window.setTimeout(() => {
    element.classList.remove("reveal");
  }, FLASH_MS);
}
