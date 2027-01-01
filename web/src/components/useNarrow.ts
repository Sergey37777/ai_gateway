import { useEffect, useState } from "react";

/** Подходит ли экран под условие, например `(width < 1000px)`; в jsdom `matchMedia` нет — нет. */
export function useNarrow(query: string): boolean {
  const [media] = useState(() =>
    typeof window.matchMedia === "function" ? window.matchMedia(query) : null,
  );
  const [matches, setMatches] = useState(media?.matches ?? false);
  useEffect(() => {
    if (media === null) return undefined;
    const onChange = () => {
      setMatches(media.matches);
    };
    media.addEventListener("change", onChange);
    return () => {
      media.removeEventListener("change", onChange);
    };
  }, [media]);
  return matches;
}
