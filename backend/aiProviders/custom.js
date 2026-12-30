// Any OpenAI-compatible service at the address the admins enter (Ollama, LM Studio, vLLM, OpenRouter, ...): the Chat
// Completions interface, as the chat always used it. Thoughts come where the service streams them (reasoning,
// reasoning_content, <think> blocks); a service that refuses tool calls or reasoning_effort gets the question again
// without them.
const crypto = require('crypto');
const { addToolCallParts, reasoningKeyOf, aiStreamEvents } = require('../ai');
const { TOOLS_REFUSED, mayBeRefusal, fileBlocks, dataUrl, refusedFiles, postTurn } = require('./shared');

// The effort levels as reasoning_effort: only from "high" on (below, the service's own default, as before)
const REASONING_EFFORT = { high: 'high', xhigh: 'high', max: 'high' };

const refusals = (sent, lookedUp) => [
  ['reasoningContent', /reasoning_content/i, sent.reasoningContent, false],
  ['reasoningEffort', /reasoning/i, sent.reasoningEffort, true],
  // Tools can only be dropped before anything was looked up
  ['tools', TOOLS_REFUSED, sent.tools && !lookedUp, true]
];

const FORM = {
  text: (text) => ({ type: 'text', text }),
  file: (file) => (file.type === 'application/pdf' ? { type: 'file', file: { filename: file.name, file_data: dataUrl(file) } } : { type: 'image_url', image_url: { url: dataUrl(file) } })
};

module.exports = {
  fileTypes: new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),

  start: ({ system, messages }) => ({ messages: [{ role: 'system', content: system }, ...messages] }),

  async turn(state, request, { provider, apiKey, signal, out, toolNames }) {
    const leave = request.leaveOut;
    const blocks = fileBlocks(leave, FORM);
    const messages = state.messages.map(({ files, intro, reasoning_content: thoughts, ...message }) => ({
      ...message,
      ...(files?.length ? { content: [...(intro ? [FORM.text(intro)] : []), ...blocks.with(files, message.content)] } : {}),
      ...(thoughts === undefined || leave.has('reasoningContent') ? {} : { reasoning_content: thoughts })
    }));
    const body = { model: provider.model, messages, stream: true };
    if (request.tools.length) {
      body.tools = request.tools;
      if (request.toolChoice === 'none') body.tool_choice = 'none';
    }
    const effort = REASONING_EFFORT[request.level];
    if (effort && !leave.has('reasoningEffort')) body.reasoning_effort = effort;
    const sent = {
      tools: Boolean(body.tools),
      reasoningEffort: Boolean(body.reasoning_effort),
      reasoningContent: messages.some((message) => message.reasoning_content !== undefined),
      ...blocks.sent
    };

    const { response, failed } = await postTurn(`${provider.baseUrl}/chat/completions`, { Authorization: `Bearer ${apiKey}` }, body, { signal, sent });
    if (failed) return failed;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const calls = new Map();
    const turn = { content: '', reasoning: '', reasoningKey: null };
    let buffer = '';
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        const chunk = JSON.parse(data);
        for (const event of aiStreamEvents(chunk)) {
          if (typeof event.content === 'string') {
            turn.content += event.content;
            out.content(event.content);
          } else if (typeof event.reasoning === 'string') {
            turn.reasoning += event.reasoning;
            out.reasoning(event.reasoning);
          } else if (event.error) {
            out.error(event.error);
          }
        }
        addToolCallParts(calls, chunk, toolNames);
        turn.reasoningKey ||= reasoningKeyOf(chunk);
      } catch { /* skip malformed chunks */ }
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach(handleLine);
      }
      handleLine(buffer + decoder.decode());
    } finally {
      reader.releaseLock();
    }
    // Calls without an id get one (some providers leave it out; nine letters and digits suit every provider)
    const named = [...calls.values()].filter((call) => call.name).map((call) => ({ ...call, id: call.id || crypto.randomBytes(5).toString('hex').slice(0, 9) }));
    return { ok: true, calls: named, text: turn.content, native: turn };
  },

  refused(failed, request, { lookedUp }) {
    if (!failed.sent || !mayBeRefusal(failed)) return null;
    const files = refusedFiles(failed, { lookedUp });
    if (files) return files;
    const found = refusals(failed.sent, lookedUp).find(([, pattern, sent]) => sent && pattern.test(failed.text));
    return found ? { part: found[0], remember: found[3] } : null;
  },

  addLookups(state, turn, results) {
    state.messages.push({
      role: 'assistant',
      content: turn.native.content,
      // DeepSeek and Kimi want a turn's thoughts back with its tool calls (under the name they sent them)
      ...(turn.native.reasoningKey === 'reasoning_content' && turn.native.reasoning ? { reasoning_content: turn.native.reasoning } : {}),
      tool_calls: turn.calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } }))
    });
    for (const { call, result } of results) state.messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    // A tool message is text in this interface: the files the lookups opened follow in a message of their own
    const files = results.flatMap((lookup) => lookup.files);
    if (files.length) state.messages.push({ role: 'user', content: '', files, intro: 'The files these lookups opened:' });
  }
};
