import type { CaseKind,Position } from './cases.ts';
import type { EventInput } from '../server/model/time.ts';
export type OwnCase={id:string;kind:CaseKind;state:string;species:string;description:string;event:EventInput;position:Position;revisions:{publicRevision:number;privateRevision:number}};
