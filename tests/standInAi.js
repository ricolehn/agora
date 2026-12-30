// A stand-in for an OpenAI-compatible AI service, and what the tests read from the server's chat: its events, the
// lookups a request carries.
const http = require('http');

/**
 * The stand-in: [answer](body, n) decides every answer - { status, message } for an error, otherwise the deltas to stream
 * ({ content }, { reasoning }, { tool_calls }). It keeps every request.
 */
async function standInProvider(answer) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (part) => { parts.push(part); });
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      requests.push(body);
      const reply = await answer(body, requests.length - 1);
      if (!Array.isArray(reply)) {
        res.writeHead(reply.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: reply.message } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const delta of reply) res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

/** The events the server streamed ([body]: its answer as text), '[DONE]' as it is. */
const eventsOf = (body) => String(body).split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim())
  .map((data) => (data === '[DONE]' ? data : JSON.parse(data)));

/** A tool call as OpenAI streams it: the name first, then the arguments in pieces. */
function toolCall(index, name, args) {
  const text = JSON.stringify(args);
  return [
    { tool_calls: [{ index, id: `call_${name}_${index}`, type: 'function', function: { name, arguments: '' } }] },
    { tool_calls: [{ index, function: { arguments: text.slice(0, Math.ceil(text.length / 2)) } }] },
    { tool_calls: [{ index, function: { arguments: text.slice(Math.ceil(text.length / 2)) } }] }
  ];
}

/** The results of the lookups a request carries. */
const toolResults = (body) => body.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));

module.exports = { standInProvider, eventsOf, toolCall, toolResults };
