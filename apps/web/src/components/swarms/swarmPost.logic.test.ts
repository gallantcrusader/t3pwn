import { expect, it } from "vite-plus/test";
import { swarmPostSendsOnKey } from "./swarmPost.logic";

const enter = {
  key: "Enter",
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  repeat: false,
  isComposing: false,
  keyCode: 13,
};
const options = { sendShortcut: "enter", body: "Carry on.", softwareKeyboardOpen: false } as const;

it.each([
  ["Enter sends", enter, options, true],
  ["Shift+Enter is a new line", { ...enter, shiftKey: true }, options, false],
  ["an IME's confirming Enter is not a send", { ...enter, keyCode: 229 }, options, false],
  ["a held Enter sends once", { ...enter, repeat: true }, options, false],
  [
    "the send-with-modifier setting is honoured",
    enter,
    { ...options, sendShortcut: "mod-enter" },
    false,
  ],
  [
    "the modifier sends under that setting",
    { ...enter, metaKey: true },
    { ...options, sendShortcut: "mod-enter" },
    true,
  ],
  [
    "a multi-line post needs the modifier when asked",
    enter,
    { ...options, sendShortcut: "mod-enter-multiline", body: "One.\nTwo." },
    false,
  ],
  [
    "an on-screen keyboard's Enter is a new line",
    enter,
    { ...options, softwareKeyboardOpen: true },
    false,
  ],
] as const)("%s", (_name, event, opts, sends) => {
  expect(swarmPostSendsOnKey(event, opts)).toBe(sends);
});
