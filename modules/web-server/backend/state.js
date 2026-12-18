import { createRuntime } from './runtime.js';

/** Un seul runtime par processus (maître ou satellite) : les sites des instances hébergées par ce nœud. */
export const runtime = createRuntime();
