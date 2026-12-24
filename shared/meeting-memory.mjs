/** Memória extrativa e temporária. Não resume com IA nem corrige o que não foi ouvido. */
export class MeetingMemory {
  constructor() { this.clear(); }
  clear() { this.recent = []; this.instructions = []; }
  add(text, at) {
    this.recent.push({text, at});
    this.recent = this.recent.filter(x => at - x.at < 180000).slice(-12);
    this.instructions = this.instructions.filter(x => at - x.at < 180000);
  }
  remember(packet) {
    if (packet.kind !== 'request') return;
    this.instructions = this.instructions.filter(x => x.id !== packet.id && packet.at - x.at < 180000);
    this.instructions.push({id:packet.id, text:packet.question, at:packet.at});
    this.instructions = this.instructions.slice(-4);
  }
  context() {
    const short = (text, max) => text.length <= max ? text : `${text.slice(0, Math.floor(max/2))} … ${text.slice(-Math.floor(max/2)+3)}`;
    const last = this.instructions.slice(-2);
    const conditional = this.instructions.findLast(x => /\bif\b[\s\S]*\b(?:id|enabled|flag|otherwise|else)\b/i.test(x.text));
    const selected = conditional && !last.includes(conditional) ? [conditional, ...last] : last;
    const earlier = selected.map(x => `Earlier instruction (transcript): ${short(x.text, 340)}`);
    const recent = this.recent.slice(-6).map(x => short(x.text, 200));
    return [...earlier, ...recent];
  }
}
