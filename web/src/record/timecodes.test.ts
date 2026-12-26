import { expect, test } from "vitest";
import { linkedTime, linkTimecodes } from "./timecodes";

test("таймкоды в скобках становятся ссылками", () => {
  expect(linkTimecodes("**Сроки [12:34]**: до пятницы [1:02:03].", 4000)).toBe(
    "**Сроки [12:34](#t=754)**: до пятницы [1:02:03](#t=3723).",
  );
  expect(linkTimecodes("Снимок [00:21, 04:33] и [00:21–00:40]", 600)).toBe(
    "Снимок [00:21](#t=21) [04:33](#t=273) и [00:21](#t=21) [00:40](#t=40)",
  );
});

test("не таймкод, готовая ссылка и время за концом записи остаются текстом", () => {
  for (const text of ["в 12:34 обед", "[пункт 1]", "[12:34](https://x.y)", "[99:59]", "[12:75]"]) {
    expect(linkTimecodes(text, 1000)).toBe(text);
  }
});

test("linkedTime", () => {
  expect(linkedTime("#t=754")).toBe(754);
  expect(linkedTime("https://x.y/#t=754")).toBeNull();
  expect(linkedTime(undefined)).toBeNull();
});
