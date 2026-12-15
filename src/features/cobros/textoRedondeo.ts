import { formatoPesos } from '../pedidos/helpers';

/** 0162: + = «a favor tuyo» (the client paid more, no change given), − = «a favor del cliente» (the difference is forgiven). */
export function textoRedondeo(amount: number): string {
  return `${formatoPesos(Math.abs(amount))} a favor ${amount > 0 ? 'tuyo' : 'del cliente'}`;
}
