// Compatibilidad del recorrido de p?rdidas.
export * from './cases.ts';
export type { CaseErrors as LossErrors } from './cases.ts';
export type PublicLoss = import('./cases.ts').PublicCase & {case_kind:'loss'};
