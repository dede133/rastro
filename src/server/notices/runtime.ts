import 'server-only';
import { getDatabase } from '../db.ts';
import { getAuth } from '../auth/auth.ts';
import { noticeHttp } from './http.ts';
export function getNoticeHttp() {return noticeHttp(getDatabase(),getAuth);}
