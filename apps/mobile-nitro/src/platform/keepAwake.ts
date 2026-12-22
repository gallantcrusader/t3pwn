import { getNativeVoice } from "../state/voice.ts";

let holds = 0;

/**
 * Keeps the screen awake until the returned release runs. Holds are counted, so one holder
 * letting go (a recording that ends) cannot put the screen to sleep under another (a download
 * waiting for approval).
 */
export function keepAwake(): () => void {
  if (holds++ === 0) getNativeVoice().setKeepAwake(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holds === 0) getNativeVoice().setKeepAwake(false);
  };
}
