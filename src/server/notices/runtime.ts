import 'server-only';
import { getDatabase } from '../db.ts';
import { getAuth } from '../auth/auth.ts';
import { noticeLimits } from './limits.ts';
import { noticeHttp } from './http.ts';
import { suggestionHttp } from './suggestion-http.ts';
export function getSuggestionHttp(){return suggestionHttp(getDatabase(),getAuth);}
export function getNoticeHttp() {return noticeHttp(getDatabase(),getAuth);}

export function getCaseHttp() {return noticeHttp(getDatabase(),getAuth,noticeLimits(),'cases');}
export function getSightingHttp() {return noticeHttp(getDatabase(),getAuth,noticeLimits(),'sightings');}
