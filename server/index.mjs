import { readFileSync } from 'node:fs';
// Capture explicit process approval before dotenv or any worker starts.
const sessionConsent = process.env.INTERVIEWLAB_SESSION_CONSENT;
delete process.env.INTERVIEWLAB_SESSION_CONSENT;
const approval = {
  INTERVIEWLAB_PRIVATE_BETA: process.env.INTERVIEWLAB_PRIVATE_BETA,
  INTERVIEWLAB_ZDR: process.env.INTERVIEWLAB_ZDR,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
};
await import('dotenv/config');
const { approvePrivateBeta } = await import('./llm/config.mjs');
const betaApproval = approvePrivateBeta(approval);
delete approval.GROQ_API_KEY;
const { createApp, warmup, shutdownRuntime, streamingTranscriber } = await import('./app.mjs');
const { attachStreamingAsr } = await import('./streaming-asr.mjs');
const { loadLocalPlaybook } = await import('./local-playbook.mjs');
const { CONTENT_LOGGING, DIAGNOSTICS, logError } = await import('./log.mjs');

const port = Number(process.env.PORT) || 3000;
const localPlaybook = loadLocalPlaybook();
let introGuide = null;
if (sessionConsent === 'primary' && process.env.INTERVIEWLAB_INTRO_FILE) {
  try {
    const guide = JSON.parse(readFileSync(process.env.INTERVIEWLAB_INTRO_FILE, 'utf8'));
    if (!guide.company || !guide.answers?.[1]?.en) throw Error();
    introGuide = guide;
    console.log('Roteiro bilíngue de triagem carregado.');
  } catch { console.warn('Roteiro de triagem indisponível. Confira o arquivo local.'); }
}
// Always loopback only. There is deliberately no HOST setting.
const server = createApp({
  localPlaybook, betaApproval, introGuide,
  cloudConsent: betaApproval && ['canonical', 'primary'].includes(sessionConsent),
  preferPrepared: sessionConsent === 'primary',
  openInterview: betaApproval && sessionConsent === 'primary',
}).listen(port, '127.0.0.1', () => {
  console.log(`Interview Lab: http://127.0.0.1:${port}`);
  if (localPlaybook) console.log(`Fatos locais carregados (data/local): ${localPlaybook.length} caracteres.`);
  console.log('Servidor local: acessível apenas a partir deste computador.');
  if (streamingTranscriber.enabled) {
    console.log(`Streaming ASR local ativado (STREAMING_CAPTIONS=1, engine=${streamingTranscriber.engine}; fallback automático para Whisper).`);
  }
  if (CONTENT_LOGGING) console.warn('AVISO DE PRIVACIDADE: INTERVIEWLAB_LOG_CONTENT=1 grava trechos de perguntas e transcrições nos logs. Use só para depurar e apague logs/ depois.');
  if (DIAGNOSTICS) console.warn('AVISO: INTERVIEWLAB_LOG_DIAGNOSTICS=1 grava mensagens e stacks de erro (redigidas) nos logs.');
  // ASR e Ollama carregam agora, não na primeira pergunta. SKIP_WARMUP=1 desliga.
  if (betaApproval && sessionConsent === 'primary') void checkInterviewStream(port);
  if (process.env.SKIP_WARMUP !== '1') warmup();
});
// Keep credentials out of subsequently spawned ASR and compiler processes.
delete process.env.GROQ_API_KEY;
const streamingGateway = attachStreamingAsr(server, { streaming: streamingTranscriber });
server.on('error', error => {
  console.error(error?.code === 'EADDRINUSE'
    ? `A porta ${port} já está em uso. Feche o outro programa ou defina PORT. No Windows, reiniciar-windows.cmd só encerra esta aplicação.`
    : `Não foi possível iniciar o servidor (${error?.code || error?.name}).`);
  process.exit(1);
});

process.on('unhandledRejection', reason => logError('Unhandled', 'promessa rejeitada sem tratamento', reason));
process.on('uncaughtException', error => { logError('Fatal', 'exceção não tratada; encerrando', error); process.exit(1); });

// Run the same request as a finalized speech turn, under the session's normal budget and consent.
async function checkInterviewStream(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'interview', language: 'en', question: 'How does rendezvous hashing distribute keys?' }),
    });
    if (response.ok) {
      const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
      const done = events.find(e => e.done);
      if (done?.stats?.provider === 'groq' && !done.guarded && !done.incomplete &&
          events.some(e => e.text?.trim()) && !events.some(e => e.error)) {
        console.log('Groq OK - resposta de teste recebida por streaming.');
        return;
      }
    }
  } catch { /* Avoid logging payloads or credentials. */ }
  console.warn('Groq NAO confirmada no teste de streaming. Confira Ajustes > Provedor e o fallback local.');
}

function stopServer() {
  streamingGateway.close();
  server.close();
  server.closeAllConnections();
  shutdownRuntime();
  setTimeout(() => process.exit(0), 1500).unref();
}
process.once('SIGINT', stopServer);
process.once('SIGTERM', stopServer);
