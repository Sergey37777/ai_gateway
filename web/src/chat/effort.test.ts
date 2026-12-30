import { expect, test } from "vitest";
import type { UiModel } from "../api/types";
import { effortFor, effortsOf, quietEffort } from "./effort";

const local: UiModel = { id: "gemma", kind: "chat" };
const claude: UiModel = {
  id: "claude",
  kind: "chat",
  cloud: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  default_effort: "medium",
};
const gpt4o: UiModel = { id: "gpt-4o", kind: "chat", cloud: true, efforts: [] };

test("список уровней — от модели; неизвестны — общий", () => {
  expect(effortsOf(claude)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(effortsOf(gpt4o)).toEqual([]);
  expect(effortsOf(local)).toEqual(["none", "low", "medium", "high"]);
  expect(effortsOf(undefined)).toEqual(["none", "low", "medium", "high"]);
});

test("неподдерживаемый уровень не отправляется", () => {
  expect(effortFor(claude, "max")).toBe("max");
  expect(effortFor(claude, "none")).toBeNull();
  expect(effortFor(local, "max")).toBeNull();
  expect(effortFor(gpt4o, "low")).toBeNull();
  expect(effortFor(claude, null)).toBeNull();
});

test("переключатель: любой уровень другой модели — «включить»", () => {
  const gemma: UiModel = { id: "gemma", kind: "chat", efforts: ["none", "medium"] };
  expect(effortFor(gemma, "high")).toBe("medium");
  expect(effortFor(gemma, "none")).toBe("none");
  expect(effortFor(gemma, null)).toBeNull();
});

test("поменьше рассуждать: выключить, иначе самый слабый уровень", () => {
  expect(quietEffort(local)).toBe("none");
  expect(quietEffort(claude)).toBe("low");
  expect(quietEffort(gpt4o)).toBeNull();
});
