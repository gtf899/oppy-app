// OPPY keeps one internal chat protocol. Provider differences stop at this boundary.
// Official references: https://ai.google.dev/gemini-api/docs/openai
// https://platform.claude.com/docs/en/api/messages/create
// https://platform.claude.com/docs/en/build-with-claude/streaming
import { parseSSE } from './protocol.mjs';

export function providerProtocol(url, protocol) {
  if (protocol !== undefined && protocol !== null && !['openai', 'anthropic'].includes(protocol)) throw new Error('Protocole de modèle inconnu.');
  return protocol || (new URL(url).hostname === 'api.anthropic.com' ? 'anthropic' : 'openai');
}

export function providerUrl(base, route) {
  // Gemini's compatibility root ends in /v1beta/openai, without another /v1.
  return base + (new URL(base).hostname === 'generativelanguage.googleapis.com' && /\/v1beta\/openai$/.test(base) ? '/' : '/v1/') + route;
}

export function providerHeaders(key, protocol) {
  return protocol === 'anthropic'
    ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
    : key ? { Authorization: `Bearer ${key}` } : {};
}

// Local llama.cpp sampling switches are not part of the OpenAI wire format.
// Strip them for known hosted APIs while preserving custom gateway extensions.
export function compatibleRequest(body, endpoint) {
  const messages = body.messages?.map(({ _oppy_anthropic_blocks, ...message }) => message);
  const result = { ...body, ...(messages ? { messages } : {}) };
  const host = new URL(endpoint).hostname;
  if (['api.openai.com', 'generativelanguage.googleapis.com', 'api.mistral.ai', 'api.groq.com', 'api.deepseek.com', 'api.x.ai'].includes(host)) {
    for (const key of ['chat_template_kwargs', 'top_k', 'min_p', 'thinking_budget_tokens', 'reasoning_budget_message']) delete result[key];
  }
  // OpenAI reasoning models reject legacy max_tokens and some sampling fields.
  if (host === 'api.openai.com' && /^(?:gpt-[56](?:[.-]|$)|o[134](?:[.-]|$))/i.test(String(body.model))) {
    if (result.max_tokens !== undefined && result.max_completion_tokens === undefined) result.max_completion_tokens = result.max_tokens;
    delete result.max_tokens;
    for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'logprobs', 'top_logprobs', 'logit_bias']) delete result[key];
  }
  return result;
}

// Anthropic lists models in pages. Bound both the total request time and page
// count, and fail on broken cursors instead of silently presenting a partial list.
export async function providerModels(fetchImpl, base, key, protocol, timeout) {
  const signal = AbortSignal.timeout(timeout), values = [], cursors = new Set();
  let address = providerUrl(base, 'models');
  for (let page = 0; page < 20; page++) {
    const response = await fetchImpl(address, { headers: providerHeaders(key, protocol), signal, redirect: 'error' });
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error('Clé refusée par le service. Vérifie-la ou crée-en une nouvelle.'), { code: 'key' });
    if (!response.ok) throw new Error(`Le serveur a répondu ${response.status}.`);
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.data)) throw new Error('Ce serveur ne renvoie pas une liste de modèles valide.');
    values.push(...body.data);
    if (protocol !== 'anthropic' || body.has_more !== true) return values;
    if (typeof body.last_id !== 'string' || !body.last_id || cursors.has(body.last_id)) throw new Error('Pagination des modèles invalide.');
    cursors.add(body.last_id);
    const next = new URL(providerUrl(base, 'models')); next.searchParams.set('after_id', body.last_id); address = next.href;
  }
  throw new Error('Trop de pages dans la liste des modèles.');
}

function contentBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (content === null || content === undefined) return [];
  if (!Array.isArray(content)) throw new Error('Contenu du message invalide.');
  return content.map(part => {
    if (part?.type === 'text') return { type: 'text', text: String(part.text || '') };
    if (part?.type === 'image_url') {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
      const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,([\s\S]+)$/.exec(url || '');
      if (data) return { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } };
      if (typeof url === 'string' && /^https:\/\//.test(url)) return { type: 'image', source: { type: 'url', url } };
      throw new Error('Image non prise en charge par le service Claude.');
    }
    throw new Error('Ce type de pièce jointe n’est pas pris en charge par le service Claude.');
  });
}

export function anthropicRequest(body) {
  const system = [], messages = [];
  for (const message of body.messages || []) {
    if (['system', 'developer'].includes(message.role)) { system.push(...contentBlocks(message.content)); continue; }
    let role = message.role, content;
    if (role === 'tool') {
      role = 'user';
      content = [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: contentBlocks(message.content) }];
    } else {
      if (!['user', 'assistant'].includes(role)) throw new Error('Rôle de message inconnu.');
      content = contentBlocks(message.content);
      if (role === 'assistant') for (const tool of message.tool_calls || []) {
        let input;
        try { input = JSON.parse(tool.function.arguments || '{}'); } catch { throw new Error('Arguments d’outil invalides dans l’historique.'); }
        content.push({ type: 'tool_use', id: tool.id, name: tool.function.name, input });
      }
      // The harness retains the provider's signed thinking blocks only in
      // memory while this turn runs. Reuse them only if the actual visible
      // text and every tool call still match the original assistant message.
      const original = message._oppy_anthropic_blocks;
      if (role === 'assistant' && Array.isArray(original)) {
        const originalTools = original.filter(b => b.type === 'tool_use');
        const currentTools = content.filter(b => b.type === 'tool_use');
        const originalText = original.filter(b => b.type === 'text').map(b => b.text).join('');
        const currentText = content.filter(b => b.type === 'text').map(b => b.text).join('');
        const sameCalls = originalTools.length === currentTools.length && originalTools.every((tool, i) =>
          tool.id === currentTools[i].id && tool.name === currentTools[i].name && JSON.stringify(tool.input) === JSON.stringify(currentTools[i].input));
        if (originalTools.length && originalText === currentText && sameCalls) content = original;
      }
    }
    if (!content.length) continue;
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...content);
    else messages.push({ role, content });
  }
  const max = body.max_completion_tokens ?? body.max_tokens;
  const request = { model: body.model, messages, max_tokens: Number.isInteger(max) && max > 0 ? max : 8192, stream: body.stream === true };
  if (system.length) request.system = system;
  // Current Claude models reject non-default sampling values, and newer API
  // versions reject these fields outright. Use the provider's defaults so the
  // local-model sampling profile does not make Claude requests fail with 400.
  if (body.stop) request.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.tools?.length) {
    request.tools = body.tools.map(tool => ({ name: tool.function.name, description: tool.function.description || '', input_schema: tool.function.parameters || { type: 'object', properties: {} } }));
    if (typeof body.tool_choice === 'string') request.tool_choice = { type: body.tool_choice === 'required' ? 'any' : body.tool_choice };
    else if (body.tool_choice?.function?.name) request.tool_choice = { type: 'tool', name: body.tool_choice.function.name };
  }
  return request;
}

const stopReason = reason => reason === 'tool_use' ? 'tool_calls' : reason === 'max_tokens' ? 'length' : 'stop';
const usage = value => ({ prompt_tokens: (value?.input_tokens || 0) + (value?.cache_creation_input_tokens || 0) + (value?.cache_read_input_tokens || 0), completion_tokens: value?.output_tokens || 0 });

export async function anthropicResponse(response, streaming, signal) {
  if (!response.ok) return response;
  if (!streaming) {
    const body = await response.json();
    const message = { role: 'assistant', content: (body.content || []).filter(c => c.type === 'text').map(c => c.text).join('') };
    const tools = (body.content || []).filter(c => c.type === 'tool_use');
    if (tools.length) message.tool_calls = tools.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } }));
    return Response.json({ id: body.id, model: body.model, choices: [{ index: 0, message, finish_reason: stopReason(body.stop_reason) }], usage: usage(body.usage) });
  }
  const cancelled = new AbortController();
  const reading = signal ? AbortSignal.any([signal, cancelled.signal]) : cancelled.signal;
  const iterator = parseSSE(response.body, { signal: reading })[Symbol.asyncIterator]();
  const encoder = new TextEncoder(); let id, model, inputUsage = {}, toolIndex = 0;
  const tools = new Map(), blocks = new Map(), fragments = new Map(); let ended = false;
  const metadata = { blocks: null };
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const next = await iterator.next();
          if (next.done) {
            if (!ended) throw new Error('Le flux Claude s’est interrompu avant la fin du message.');
            controller.close(); return;
          }
          const event = next.value;
          if (event.type === 'error') throw new Error(`Service Claude : ${event.error?.message || 'erreur pendant la réponse.'}`);
          let delta = null, finish_reason = null, tokenUsage;
          if (event.type === 'message_start') {
            id = event.message?.id; model = event.message?.model; inputUsage = event.message?.usage || {}; delta = { role: 'assistant' };
          } else if (event.type === 'content_block_start') {
            const block = event.content_block;
            if (block && ['text', 'tool_use', 'thinking', 'redacted_thinking'].includes(block.type)) blocks.set(event.index, structuredClone(block));
            if (block?.type === 'tool_use') {
              const index = toolIndex++; tools.set(event.index, index);
              delta = { tool_calls: [{ index, id: block.id, type: 'function', function: { name: block.name, arguments: Object.keys(block.input || {}).length ? JSON.stringify(block.input) : '' } }] };
            } else if (block?.type === 'text' && block.text) delta = { content: block.text };
          } else if (event.type === 'content_block_delta') {
            const block = blocks.get(event.index), change = event.delta;
            if (block && change?.type === 'text_delta') block.text = (block.text || '') + change.text;
            if (block && change?.type === 'thinking_delta') block.thinking = (block.thinking || '') + change.thinking;
            if (block && change?.type === 'signature_delta') block.signature = (block.signature || '') + change.signature;
            if (block && change?.type === 'input_json_delta') fragments.set(event.index, (fragments.get(event.index) || '') + change.partial_json);
            if (event.delta?.type === 'text_delta') delta = { content: event.delta.text };
            else if (event.delta?.type === 'input_json_delta') {
              if (!tools.has(event.index)) throw new Error('Fragment d’outil Claude sans début d’appel.');
              delta = { tool_calls: [{ index: tools.get(event.index), function: { arguments: event.delta.partial_json } }] };
            }
          } else if (event.type === 'content_block_stop') {
            const block = blocks.get(event.index), json = fragments.get(event.index);
            if (block?.type === 'tool_use' && json) { try { block.input = JSON.parse(json); } catch { throw new Error('Arguments d’outil Claude incomplets.'); } }
          } else if (event.type === 'message_delta') {
            delta = {}; finish_reason = stopReason(event.delta?.stop_reason); tokenUsage = usage({ ...inputUsage, ...event.usage });
          } else if (event.type === 'message_stop') {
            // Some test proxies omit content_block_stop; finalize any fragments
            // at message end as well. Never emit signatures in the event stream.
            for (const [index, json] of fragments) {
              const block = blocks.get(index);
              if (block?.type === 'tool_use' && json) { try { block.input = JSON.parse(json); } catch { throw new Error('Arguments d’outil Claude incomplets.'); } }
            }
            const original = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block);
            if (original.some(b => b.type === 'tool_use') && original.some(b => b.type === 'thinking' || b.type === 'redacted_thinking')) metadata.blocks = original;
            ended = true; controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close();
            await iterator.return?.(); return;
          }
          if (delta) {
            controller.enqueue(encoder.encode('data: ' + JSON.stringify({ id, model, choices: [{ index: 0, delta, finish_reason }], ...(tokenUsage ? { usage: tokenUsage } : {}) }) + '\n\n')); return;
          }
        }
      } catch (error) { controller.error(error); Promise.resolve(iterator.return?.()).catch(() => {}); }
    },
    cancel(reason) { cancelled.abort(reason || new Error('Lecture annulée.')); Promise.resolve(iterator.return?.()).catch(() => {}); },
  });
  const wrapped = new Response(stream, { status: response.status, headers: { 'Content-Type': 'text/event-stream' } });
  wrapped.oppyProviderMetadata = metadata;
  return wrapped;
}
