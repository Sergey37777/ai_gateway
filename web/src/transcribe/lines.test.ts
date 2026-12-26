import { expect, test } from "vitest";
import { resizeTarget, shiftTarget, targetKey, wordOffsets } from "./lines";

test("wordOffsets: первое слово каждой группы", () => {
  expect(wordOffsets([["а", "б"], [], ["в"]])).toEqual([0, 2, 2]);
  expect(wordOffsets([])).toEqual([]);
});

test("ключ различает слова и сегменты", () => {
  expect(targetKey({ words: [1, 2] })).toBe("w1-2");
  expect(targetKey({ segment: 12 })).toBe("s12");
});

test("после правки сдвигаются только строки ниже", () => {
  const edited = { words: [2, 4] } as const;
  expect(shiftTarget({ words: [4, 6] }, edited, -1)).toEqual({ words: [3, 5] });
  expect(shiftTarget({ words: [0, 2] }, edited, 3)).toEqual({ words: [0, 2] });
  expect(shiftTarget({ segment: 1 }, { segment: 0 }, 0)).toEqual({ segment: 1 });
  expect(resizeTarget(edited, 2)).toEqual({ words: [2, 6] });
});
