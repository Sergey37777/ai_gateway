import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

function showModal(this: HTMLDialogElement) {
  this.open = true;
}

function close(this: HTMLDialogElement) {
  this.open = false;
  this.dispatchEvent(new Event("close"));
}

// в jsdom у <dialog> нет showModal/close; у тестов в окружении node нет и самого <dialog>
if (typeof HTMLDialogElement !== "undefined") {
  Object.assign(HTMLDialogElement.prototype, { showModal, close });
}
