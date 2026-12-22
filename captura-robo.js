// Captura do microfone para o reconhecedor do robô (jeito moderno, mais confiável no iPad).
// Junta o som em pedaços de 4096 amostras e manda para a página.
class Captura extends AudioWorkletProcessor{
  constructor(){super();this.b=new Float32Array(4096);this.i=0}
  process(ins){const c=ins[0]&&ins[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.i++]=c[k];if(this.i===4096){this.port.postMessage(this.b,[this.b.buffer]);this.b=new Float32Array(4096);this.i=0}}}return true}
}
registerProcessor('captura-robo',Captura);
