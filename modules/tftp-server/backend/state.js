import { createRuntime } from './runtime.js';

/** Un seul runtime par processus (maître ou satellite) : les serveurs TFTP des instances hébergées par ce nœud. */
export const runtime = createRuntime();
