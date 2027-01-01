import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { Downloads } from "./Downloads";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("скачивает запись в выбранном формате под её именем", async () => {
  const blobs: Blob[] = [];
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        blobs.push(blob);
        return "blob:x";
      },
      revokeObjectURL: () => undefined,
    }),
  );
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  const onDone = vi.fn<() => void>();
  render(
    <Downloads
      result={{
        text: "Привет",
        language: "russian",
        duration: 1,
        segments: [{ id: 0, start: 0, end: 1, text: " Привет" }],
        words: [],
        speakers: null,
        revision: 0,
        edited: false,
        raw: "{}",
      }}
      name="Совещание"
      onDone={onDone}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "srt" }));
  expect(names).toEqual(["Совещание.srt"]);
  expect(await blobs[0]?.text()).toContain("00:00:00,000 --> 00:00:01,000");
  expect(onDone).toHaveBeenCalled();
});
