/**
 * Glossário contextual (sem IA): procura, na própria resposta, termos técnicos que podem atrapalhar a compreensão
 * e devolve "termo em inglês + explicação curta em português". Palavras comuns não entram.
 */
const G = (term, re, pt) => ({ term, re, pt });

export const GLOSSARY = [
  G('idempotent', /\bidempoten\w*/i, 'Repetir a operação várias vezes tem o mesmo efeito de executá-la uma vez.'),
  G('exponential backoff', /\bexponential back-?off\b|\bback-?off\b/i, 'Esperar um tempo que dobra a cada nova tentativa.'),
  G('jitter', /\bjitter\b/i, 'Variação aleatória na espera para os clientes não tentarem todos ao mesmo tempo.'),
  G('transient failure', /\btransient (?:failures?|errors?|faults?|exceptions?)\b/i, 'Falha temporária que provavelmente passa sozinha (timeout, rede).'),
  G('thundering herd', /\bthundering herd\b/i, 'Muitos clientes tentando ao mesmo tempo e derrubando o serviço.'),
  G('circuit breaker', /\bcircuit breakers?\b/i, 'Para de chamar um serviço que está falhando por um tempo, para ele se recuperar.'),
  G('dependency injection', /\bdependency injection\b/i, 'As dependências de uma classe são entregues de fora, em vez de ela criá-las.'),
  G('inversion of control', /\binversion of control\b|\bIoC\b/, 'O framework controla a criação e o fluxo, não o seu código.'),
  G('service lifetime', /\b(?:singleton|scoped) lifetime\b|\bscoped\b/i, 'Por quanto tempo a instância vive: uma vez (singleton), por requisição (scoped) ou sempre nova (transient).'),
  G('SOLID', /\bSOLID\b/, 'Cinco princípios de design orientado a objetos.'),
  G('Liskov substitution', /\bliskov\b/i, 'Uma subclasse deve poder substituir a classe base sem quebrar o comportamento.'),
  G('open/closed principle', /\bopen[ /-]closed\b/i, 'Aberto para extensão, fechado para modificação.'),
  G('polymorphism', /\bpolymorphi\w*/i, 'Tipos diferentes respondem à mesma chamada, cada um à sua maneira.'),
  G('encapsulation', /\bencapsulat\w*/i, 'Esconder o estado interno e expor só o necessário.'),
  G('race condition', /\brace conditions?\b/i, 'O resultado depende da ordem em que as threads executam.'),
  G('deadlock', /\bdeadlocks?\b/i, 'Duas threads esperam uma pela outra para sempre.'),
  G('thread-safe', /\bthread[- ]safe(?:ty)?\b/i, 'Pode ser usado por várias threads ao mesmo tempo sem corromper os dados.'),
  G('atomic', /\batomic(?:ally)?\b|\bInterlocked\b/i, 'Operação que acontece por inteiro ou não acontece, sem estados intermediários visíveis.'),
  G('semaphore', /\bsemaphore\w*\b/i, 'Limita quantas threads entram ao mesmo tempo em um trecho.'),
  G('garbage collection', /\bgarbage collect\w*|\bGC\b/, 'O .NET libera sozinho a memória de objetos que ninguém mais usa.'),
  G('boxing', /\bboxing\b|\bunboxing\b/i, 'Converter um tipo de valor em objeto (aloca memória no heap).'),
  G('finalizer', /\bfinalizers?\b/i, 'Método chamado pelo GC antes de destruir o objeto; é o último recurso.'),
  G('cancellation token', /\bcancellation tokens?\b/i, 'Sinal que avisa uma operação em andamento para parar.'),
  G('async/await', /\basync\/await\b|\bawait\b/i, 'Espera o resultado sem bloquear a thread.'),
  G('TPL', /\bTask Parallel Library\b|\bTPL\b/, 'Biblioteca do .NET para tarefas e paralelismo.'),
  G('CQRS', /\bCQRS\b/, 'Separar o modelo de comandos (escrita) do de consultas (leitura).'),
  G('repository pattern', /\brepository pattern\b/i, 'Camada que esconde o acesso a dados atrás de uma interface.'),
  G('unit of work', /\bunit of work\b/i, 'Agrupa várias alterações em uma única transação.'),
  G('clean architecture', /\bclean architecture\b/i, 'Dependências apontam para o domínio; a infraestrutura fica nas bordas.'),
  G('eventual consistency', /\beventual(?:ly)? consisten\w*/i, 'Os dados ficam iguais em todos os lugares depois de um tempo, não imediatamente.'),
  G('horizontal scaling', /\bhorizontal(?:ly)? scal\w*|\bscale out\b/i, 'Aumentar a capacidade adicionando mais instâncias.'),
  G('sharding', /\bshard(?:ing|s)?\b/i, 'Dividir os dados entre vários bancos ou servidores.'),
  G('throughput', /\bthroughput\b/i, 'Quantidade de trabalho processada por segundo.'),
  G('latency', /\blatency\b/i, 'Tempo entre fazer o pedido e receber a resposta.'),
  G('cache invalidation', /\bcache invalidation\b|\binvalidate the cache\b/i, 'Decidir quando um dado em cache deixou de valer.'),
  G('memoization', /\bmemoiz\w*/i, 'Guardar o resultado de uma chamada para não recalcular.'),
  G('middleware', /\bmiddleware\b/i, 'Etapa do pipeline de requisição que pode tratar ou repassar o pedido.'),
  G('SARGable', /\bsargab\w*/i, 'Condição SQL que permite usar índice.'),
  G('execution plan', /\bexecution plan\b/i, 'O caminho que o banco escolheu para executar a consulta.'),
  G('token bucket', /\btoken bucket\b/i, 'Limitador que gasta uma ficha por requisição e repõe fichas com o tempo.'),
  G('trade-off', /\btrade-?offs?\b/i, 'O que você ganha e o que perde com cada escolha.'),
  G('blocker', /\bblockers?\b/i, 'Impedimento que trava o seu trabalho.'),
  G('rollback', /\broll(?:ed)? ?back\b/i, 'Voltar a versão anterior depois de um problema.')
];

/** Termos da resposta que valem uma explicação (no máximo `max`, na ordem em que aparecem no texto). */
export function findGlossary(text, max = 6) {
  const source = String(text || '');
  return GLOSSARY.map(entry => ({ entry, at: source.search(entry.re) })).filter(x => x.at >= 0)
    .sort((a, b) => a.at - b.at).slice(0, max).map(({ entry }) => ({ term: entry.term, pt: entry.pt }));
}
