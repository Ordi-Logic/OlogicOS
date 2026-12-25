import { normalizeForm } from './questions.js';
import { normalizeCondition, MAX_ACTIONS } from './followups.js';
import { redactDeep } from './redact.js';
import { scopeOf } from './tools.js';
import { findInstance } from './instance-ref.js';
import * as S from './store.js';

/**
 * Outils locaux `copilot_*` : servis par le module lui-même, sans passer par le registre MCP ni toucher l'infrastructure.
 * Construits pour UNE exécution d'une conversation (utilisateur, conversation, run) : jamais exposés au diagnostic MCP.
 */
const MAX_WAIT_SEC = 24 * 3600;
const MAX_DELAY_SEC = 7 * 86400;
const MAX_NOTIFICATIONS_PER_RUN = 5;
const TASK_STATUSES = ['pending', 'in_progress', 'done', 'failed'];
const fail = (error, message) => ({ error, message });
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });

export function buildLocalTools(ctx, { actor, conversation, instance, runId, language, disabledModules = [], origin = null, chain = 0, emit, questions, followups }) {
  const tools = new Map();
  const add = (name, description, inputSchema, handler) => tools.set(name, { name, description, inputSchema, handler, moduleId: null, readOnly: true, destructive: false, virtual: true });
  const conversationId = conversation._id;
  const base = { userId: actor.id, conversationId, instanceId: instance.id, language, disabledModules, chain };

  /** Listes proposées par les champs `instance` / `storage` : lues avec les droits de l'utilisateur, jamais fournies par le modèle. */
  const listsFor = async (fields) => {
    const needs = (type) => Array.isArray(fields) && fields.some((f) => f?.type === type);
    const lists = {};
    if (needs('instance')) {
      const r = await ctx.mcp.callTool('ologicos_list_instances', {}, { ...scopeOf(actor), readOnly: true });
      lists.instance = (r.isError ? [] : r.value ?? []).filter((i) => !disabledModules.includes(i.moduleId));
    }
    // `ai: true` : seuls les stockages que les outils de l'assistant peuvent réellement utiliser.
    if (needs('storage') && ctx.storage) lists.storage = await ctx.storage.list({ role: actor.role, ai: true });
    return lists;
  };

  add('copilot_ask_user', 'Ask the user one or more questions with a form displayed in the chat, and wait for the answers. Field types: text, number, boolean, choice, multichoice (choice and multichoice need `options`), instance, storage. To have the user pick a configured instance (machine, service) or a storage, ALWAYS use type `instance` or `storage`: the form lists them by name, so give no `options`, only an optional `filter` to narrow the list to what fits (e.g. `modules` = the module that manages Linux hosts to offer Linux machines only). `multiple` allows several picks. The answer holds instance ids or storage refs, with names in `selected`. Never ask for passwords or tokens.',
    obj({
      title: { type: 'string', maxLength: 200 },
      fields: { type: 'array', minItems: 1, maxItems: 8, items: obj({
        id: { type: 'string' }, label: { type: 'string' }, type: { enum: ['text', 'number', 'boolean', 'choice', 'multichoice', 'instance', 'storage'] },
        required: { type: 'boolean' }, options: { type: 'array', items: { type: 'string' } },
        multiple: { type: 'boolean', description: 'instance / storage only: allow several picks.' },
        filter: obj({
          modules: { type: 'array', items: { type: 'string' }, description: 'instance: module ids to keep.' },
          instanceIds: { type: 'array', items: { type: 'string' }, description: 'instance: keep only these ids or names (when you already know which ones qualify).' },
          tags: { type: 'array', items: { type: 'string' }, description: 'instance: instances with one of these tags.' },
          kinds: { type: 'array', items: { enum: ['module', 'system', 'ssh', 'mount'] }, description: 'storage: file manager source, integration connector, SSH machine, module folder.' },
          types: { type: 'array', items: { type: 'string' }, description: 'storage: protocol (sftp, s3, smb, local...).' },
          write: { type: 'boolean', description: 'storage: writable only.' },
        }),
      }, ['id', 'label', 'type']) },
    }, ['title', 'fields']),
    async (args, { callId }) => {
      const form = normalizeForm(args, await listsFor(args?.fields));
      if (form.problem) return fail('invalid_arguments', form.problem);
      const r = await questions.ask({ runId, conversationId, userId: actor.id, callId, ...form, emit });
      if (r.status === 'answered') return { answers: r.answers, ...(r.selected ? { selected: r.selected } : {}) };
      return { answered: false, reason: r.status, message: r.status === 'skipped' ? 'The user skipped the form. Continue without it or explain what you need.' : 'No answer was received. Do not ask again with a form now; end your reply and let the user answer in the chat.' };
    });

  add('copilot_update_tasks', 'Show or update the checklist of the current work in the chat. Always send the full list; it replaces the previous one. An empty list hides it.',
    obj({ items: { type: 'array', maxItems: 20, items: obj({ label: { type: 'string', maxLength: 200 }, status: { enum: TASK_STATUSES } }, ['label', 'status']) } }, ['items']),
    async (args) => {
      if (!Array.isArray(args.items) || args.items.length > 20) return fail('invalid_arguments', '`items` must be an array of at most 20 tasks.');
      const tasks = args.items.map((t) => ({ label: text(t?.label, 200), status: t?.status }));
      if (tasks.some((t) => !t.label || !TASK_STATUSES.includes(t.status))) return fail('invalid_arguments', `Each task needs a \`label\` and a \`status\` among: ${TASK_STATUSES.join(', ')}.`);
      await S.saveConversation(ctx, conversationId, { tasks });
      emit('tasks-updated', { tasks });
      return { ok: true, count: tasks.length };
    });

  if (ctx.users && followups) {
    const instruction = { type: 'string', maxLength: 2000, description: 'What you must verify or do when you wake up. Self-contained.' };
    const actions = {
      type: 'array', maxItems: MAX_ACTIONS,
      description: 'REQUIRED if you plan to run any tool that modifies something when you wake up: list each call with its exact arguments, so the user can approve it in advance. Never list read-only tools (checks, status, list): they need no approval, mention them in `instruction` instead. Omit for a check that only reads.',
      items: obj({ tool: { type: 'string', maxLength: 64 }, args: { type: 'object' }, reason: { type: 'string', maxLength: 300 } }, ['tool', 'args']),
    };
    /** Actions déclarées → { list } prêtes à être présentées à l'utilisateur, ou { problem } pour le modèle. */
    const plannedActions = async (raw, allowed) => {
      if (raw === undefined || raw === null) return { list: [] };
      if (!Array.isArray(raw) || raw.length > MAX_ACTIONS) return { problem: fail('invalid_arguments', `\`actions\` must be an array of at most ${MAX_ACTIONS} calls.`) };
      const list = [];
      let instances = null;
      for (const a of raw) {
        const def = allowed.get(a?.tool);
        if (def?.readOnly) continue; // rien à pré-approuver : le réveil l'appellera librement
        if (!def || def.virtual) return { problem: fail('invalid_tool', `"${a?.tool}" is not an available modifying tool. Only list calls that change something; load the tool first if needed.`) };
        if (def.approvalSecrets) return { problem: fail('invalid_tool', `"${a.tool}" needs a secret typed by the user when it runs and cannot be approved in advance. Leave it out of \`actions\`.`) };
        let args = a.args;
        if (!args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 4000) return { problem: fail('invalid_arguments', `\`args\` of "${a.tool}" must be a small JSON object.`) };
        // L'utilisateur doit voir exactement ce qu'il approuve : aucun argument masqué.
        if (JSON.stringify(args).includes('secretref:') || JSON.stringify(redactDeep(args)) !== JSON.stringify(args)) return { problem: fail('invalid_arguments', `"${a.tool}" has secret arguments and cannot be approved in advance. Leave it out of \`actions\`.`) };
        const pre = await ctx.mcp.precheck?.(a.tool, args, scopeOf(actor));
        if (pre && pre.ok === false) return { problem: fail('invalid_call', `${a.tool}: ${pre.message}. Fix the arguments.`) };
        let instanceName = null;
        if (Array.isArray(args.instanceIds) && args.instanceIds.length <= 20) {
          instances ??= (await ctx.mcp.callTool('ologicos_list_instances', {}, { ...scopeOf(actor), readOnly: true })).value ?? [];
          const found = args.instanceIds.map((r) => findInstance(instances, r, def.moduleId));
          const bad = args.instanceIds.filter((_, i) => !found[i]);
          if (bad.length) return { problem: fail('unknown_instance', `${a.tool}: instanceIds ${JSON.stringify(bad)} do not exist for module ${def.moduleId}.`) };
          instanceName = found.map((f) => f.name).join(', ');
          args = { ...args, instanceIds: [...new Set(found.map((f) => f.instanceId))] }; // au réveil, la comparaison porte sur les ids
        } else if (typeof args.instanceId === 'string') {
          instances ??= (await ctx.mcp.callTool('ologicos_list_instances', {}, { ...scopeOf(actor), readOnly: true })).value ?? [];
          const found = findInstance(instances, args.instanceId, def.moduleId);
          if (!found) return { problem: fail('unknown_instance', `${a.tool}: instanceId "${args.instanceId}" does not exist for module ${def.moduleId}.`) };
          instanceName = found.name;
          args = { ...args, instanceId: found.instanceId }; // au réveil, la comparaison porte sur l'id
        }
        list.push({ tool: a.tool, args, reason: text(a.reason, 300), instanceName, destructive: !!def.destructive });
      }
      return { list };
    };
    add('copilot_schedule_check', 'Schedule yourself to be woken up in this conversation after a delay (60 seconds to 7 days), even if the user has closed the window. Use it whenever you offer to check something later.',
      obj({ delaySec: { type: 'integer', minimum: 60, maximum: MAX_DELAY_SEC, description: 'Delay in SECONDS (not minutes): 5 minutes = 300, 1 hour = 3600.' }, instruction, actions }, ['delaySec', 'instruction']),
      async (args, { allowed } = {}) => {
        const what = text(args.instruction, 2000);
        const delaySec = Number(args.delaySec);
        if (!what || !Number.isInteger(delaySec) || delaySec < 60 || delaySec > MAX_DELAY_SEC) return fail('invalid_arguments', `\`delaySec\` must be an integer number of SECONDS between 60 and ${MAX_DELAY_SEC} (5 minutes = 300), and \`instruction\` is required.`);
        const planned = await plannedActions(args.actions, allowed);
        if (planned.problem) return planned.problem;
        return followups.create({ ...base, kind: 'timer', delaySec, instruction: what, actions: planned.list });
      });

    add('copilot_wait_for', 'Wait in the background until a READ-ONLY tool returns a given state, then be woken up in this conversation (also woken up if the timeout is reached). The tool is replayed every `intervalSec` without using the model. `condition.path` is a dot path into the tool result (e.g. "status", "vms.0.state"); ops: succeeds, exists, eq, neq, gt, gte, lt, lte, contains. Call the tool once yourself first to learn the shape of its result.',
      obj({
        tool: { type: 'string', maxLength: 64 }, args: { type: 'object' },
        condition: obj({ path: { type: 'string' }, op: { enum: ['succeeds', 'exists', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains'] }, value: {} }, ['op']),
        intervalSec: { type: 'integer', minimum: 15, maximum: 3600 }, timeoutSec: { type: 'integer', minimum: 60, maximum: MAX_WAIT_SEC }, instruction, actions,
      }, ['tool', 'condition', 'instruction']),
      async (args, { allowed }) => {
        const def = allowed.get(args.tool);
        if (!def || !def.readOnly) return fail('invalid_tool', 'Only an available read-only tool can be watched.');
        const condition = normalizeCondition(args.condition);
        if (!condition) return fail('invalid_arguments', 'Invalid `condition`: give `op`, a dot `path`, and a string, number or boolean `value` for comparison operators.');
        const toolArgs = args.args ?? {};
        if (typeof toolArgs !== 'object' || Array.isArray(toolArgs) || JSON.stringify(toolArgs).length > 4000) return fail('invalid_arguments', '`args` must be a small JSON object.');
        if (JSON.stringify(toolArgs).includes('secretref:')) return fail('invalid_arguments', 'Secret references cannot be used in a background watch.');
        const what = text(args.instruction, 2000);
        if (!what) return fail('invalid_arguments', '`instruction` is required.');
        const intervalSec = Math.min(3600, Math.max(15, Math.round(Number(args.intervalSec) || 30)));
        const delaySec = Math.min(MAX_WAIT_SEC, Math.max(60, Math.round(Number(args.timeoutSec) || 3600)));
        const planned = await plannedActions(args.actions, allowed);
        if (planned.problem) return planned.problem;
        return followups.create({ ...base, kind: 'wait', delaySec, instruction: what, actions: planned.list, wait: { tool: args.tool, args: toolArgs, condition, intervalSec } });
      });

    add('copilot_cancel_check', 'Cancel a pending scheduled check or background wait of this conversation, by the id returned when it was created.',
      obj({ id: { type: 'string', maxLength: 64 } }, ['id']),
      async (args) => (typeof args.id === 'string' && await followups.cancel(args.id, { conversationId }) ? { ok: true } : fail('not_found', 'No pending check with this id in this conversation.')));
  }

  // Une exécution automatique n'écrit jamais en mémoire : un résultat d'outil piégé ne doit pas s'installer dans les prochaines conversations.
  if (origin !== 'followup') {
    add('copilot_remember', `Save a short durable note about this homelab or the user's preferences; it is shown to you in future conversations of this user. Never store secrets. At most ${S.MAX_MEMORIES} notes of ${S.MAX_MEMORY_CHARS} characters.`,
      obj({ text: { type: 'string', maxLength: S.MAX_MEMORY_CHARS } }, ['text']),
      async (args) => {
        const note = typeof args.text === 'string' ? args.text.trim() : '';
        if (!note || note.length > S.MAX_MEMORY_CHARS) return fail('invalid_arguments', `\`text\` must contain 1 to ${S.MAX_MEMORY_CHARS} characters.`);
        const id = await S.addMemory(ctx, actor.id, note);
        return id ? { ok: true, id } : fail('memory_full', `The user already has ${S.MAX_MEMORIES} notes. Forget an obsolete one first.`);
      });
    add('copilot_forget', 'Delete one of the saved notes of this user, by its id.',
      obj({ id: { type: 'string', maxLength: 64 } }, ['id']),
      async (args) => (typeof args.id === 'string' && await S.deleteMemory(ctx, actor.id, args.id) ? { ok: true } : fail('not_found', 'No note with this id.')));
  }

  if (ctx.integrations) {
    const shared = ['admin', 'operator'].includes(actor.role);
    const channels = [...(actor.email ? ['email'] : []), ...(shared ? ['notification'] : [])];
    if (channels.length) {
      let sent = 0;
      add('copilot_notify_me', `Send a message outside the chat, e.g. the outcome of a scheduled check while the user is away. Use it only if the user asked to be notified. Channels: ${channels.map((c) => (c === 'email' ? '"email" (to the user\'s own address)' : '"notification" (the default notification connector)')).join(', ')}.`,
        obj({ title: { type: 'string', maxLength: 150 }, message: { type: 'string', maxLength: 4000 }, channel: { enum: channels } }, ['title', 'message', 'channel']),
        async (args) => {
          const title = text(args.title, 150).replace(/[\r\n]+/g, ' '); const message = text(args.message, 4000);
          if (!title || !message || !channels.includes(args.channel)) return fail('invalid_arguments', `\`title\`, \`message\` and \`channel\` (${channels.join(', ')}) are required.`);
          if (sent >= MAX_NOTIFICATIONS_PER_RUN) return fail('rate_limited', 'Too many notifications in this run.');
          sent += 1;
          const r = args.channel === 'email'
            ? await ctx.integrations.email.send({ to: actor.email, subject: title, text: message, hud: { title, message, lang: language } })
            : await ctx.integrations.notify({ severity: 'info', title, message });
          return r.ok ? { ok: true } : fail('notification_failed', `The message was not sent (${r.code ?? 'ERROR'}). The connector may not be configured.`);
        });
    }
  }
  return tools;
}
