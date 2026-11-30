import { mapConfig } from '../../../server/maps.ts';
export const dynamic='force-dynamic';
export function GET() {return Response.json(mapConfig(),{headers:{'Cache-Control':'no-store'}});}
