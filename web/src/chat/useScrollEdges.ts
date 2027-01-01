import { useEffect, useState, type RefObject } from "react";

/** Дальше от конца — показывать «Вниз»: больше, чем порог слежения за ответом. */
const AWAY = 160;

/** Прокручено ли от начала (`moved`) и далеко ли до конца (`away`). */
export function useScrollEdges(box: RefObject<HTMLElement | null>): {
  moved: boolean;
  away: boolean;
} {
  const [edges, setEdges] = useState({ moved: false, away: false });

  // после каждого рендера: ответ растёт и без событий прокрутки
  useEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const update = () => {
      const moved = element.scrollTop > 4;
      const away = element.scrollHeight - element.scrollTop - element.clientHeight > AWAY;
      setEdges((old) => (old.moved === moved && old.away === away ? old : { moved, away }));
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      element.removeEventListener("scroll", update);
    };
  });

  return edges;
}
