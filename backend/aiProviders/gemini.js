// Gemini through Google's own interface, the Gemini API: Gemini's thinking comes as a readable summary
// (thinkingConfig.includeThoughts), which the chat shows; it decides itself how long it thinks. The parts of its turns
// - with their thought signatures - go back unchanged with the next turn of a question, as the API requires.
const { TOOLS_REFUSED, mayBeRefusal, fileBlocks, refusedFiles, postTurn, readEvents, fromFirstQuestion, resultObject } = require('./shared');

const FORM = {
  text: (text) => ({ text }),
  file: ({ type, data }) => ({ inlineData: { mimeType: type, data } })
};

/** Does [model] take the files of a lookup inside its function response: from Gemini 3 on. */
const takesNestedFiles = (model) => Number(/gemini-(\d+)/i.exec(model)?.[1]) >= 3;

/**
 * The results of lookups as one turn: the files a lookup opened inside its function response ([nested]) - or, for the
 * models that refuse that, behind all function responses, named in order by the line after them (with that line in
 * front Gemini 2.5 passed over the files).
 */
function resultParts(results, blocks, nested) {
  const files = results.flatMap((lookup) => lookup.files);
  const shown = files.filter(blocks.shown);
  const inside = (lookup) => lookup.files.filter(blocks.shown).map((file) => {
    const { inlineData } = blocks.block(file);
    return { inlineData: { displayName: file.name, ...inlineData } };
  });
  const parts = results.map((lookup) => {
    const own = nested ? inside(lookup) : [];
    return { functionResponse: { ...lookup.response, ...(own.length ? { parts: own } : {}) } };
  });
  if (!nested && shown.length) parts.push(...shown.map(blocks.block), FORM.text(`The files above, in order: ${shown.map((file) => file.label).join(', ')}`));
  return [...parts, ...files.filter((file) => !blocks.shown(file)).map(blocks.missing)];
}

module.exports = {
  fileTypes: new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']),

  start: ({ system, messages }) => ({
    system,
    contents: fromFirstQuestion(messages).map(({ role, content, files = [] }) => ({ role: role === 'assistant' ? 'model' : 'user', text: content, files }))
  }),

  async turn(state, request, { provider, apiKey, signal, out }) {
    const leave = request.leaveOut;
    const blocks = fileBlocks(leave, FORM);
    const nested = takesNestedFiles(provider.model) && !leave.has('nestedFiles');
    const contents = state.contents.map(({ role, parts, results, files, text }) => ({
      role,
      parts: parts || (results ? resultParts(results, blocks, nested) : [...blocks.of(files), ...(text ? [FORM.text(text)] : [])])
    }));
    const body = { systemInstruction: { parts: [{ text: state.system }] }, contents };
    if (request.tools.length) {
      body.tools = [{ functionDeclarations: request.tools.map(({ function: tool }) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }];
      body.toolConfig = { functionCallingConfig: { mode: request.toolChoice === 'none' ? 'NONE' : 'AUTO' } };
    }
    if (!leave.has('thinking')) body.generationConfig = { thinkingConfig: { includeThoughts: true } };
    const nestedFiles = nested && contents.some((content) => content.parts.some((part) => part.functionResponse?.parts));
    const sent = { tools: Boolean(body.tools), thinking: Boolean(body.generationConfig), nestedFiles, ...blocks.sent };

    const url = `${provider.baseUrl}/v1beta/models/${encodeURIComponent(provider.model)}:streamGenerateContent?alt=sse`;
    const { response, failed } = await postTurn(url, { 'x-goog-api-key': apiKey }, body, { signal, sent });
    if (failed) return failed;

    const parts = [];
    const calls = [];
    let text = '';
    let failure = null;
    await readEvents(response, (data) => {
      let chunk;
      try { chunk = JSON.parse(data); } catch { return; }
      if (chunk?.error) {
        failure = chunk.error.message || 'AI provider error';
        return;
      }
      for (const part of chunk?.candidates?.[0]?.content?.parts || []) {
        parts.push(part);
        if (typeof part.text === 'string' && part.text) {
          if (part.thought) out.reasoning(part.text);
          else {
            text += part.text;
            out.content(part.text);
          }
        }
        if (part.functionCall?.name) {
          calls.push({
            id: part.functionCall.id || `call${calls.length + 1}`,
            ownId: part.functionCall.id || null,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {})
          });
        }
      }
    });
    if (failure) {
      out.error(failure);
      return { ok: true, calls: [], text, native: parts };
    }
    return { ok: true, calls, text, native: parts };
  },

  refused(failed, request, { lookedUp }) {
    if (!failed.sent || !mayBeRefusal(failed)) return null;
    const text = failed.text || '';
    if (failed.sent.nestedFiles && /function ?response/i.test(text)) return { part: 'nestedFiles', remember: true };
    const files = refusedFiles(failed, { lookedUp });
    if (files) return files;
    if (failed.sent.thinking && /think/i.test(text)) return { part: 'thinking', remember: true };
    if (failed.sent.tools && !lookedUp && TOOLS_REFUSED.test(text)) return { part: 'tools', remember: true };
    return null;
  },

  addLookups(state, turn, results) {
    // Gemini's turn goes back as it came (thought signatures included), then the results as function responses
    state.contents.push({ role: 'model', parts: turn.native });
    state.contents.push({
      role: 'user',
      results: results.map(({ call, result, files }) => ({ response: { ...(call.ownId ? { id: call.ownId } : {}), name: call.name, response: resultObject(result) }, files }))
    });
  }
};
