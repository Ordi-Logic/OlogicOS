import { runRegex } from './regex';

self.onmessage = (e: MessageEvent<{ pattern: string; flags: string; text: string }>) => {
  self.postMessage(runRegex(e.data.pattern, e.data.flags, e.data.text));
};
