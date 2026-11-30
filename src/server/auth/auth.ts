import 'server-only';
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { getDatabase } from '../db.ts';
import { authEnvironment,neutralAlias,SESSION_SECONDS,SESSION_UPDATE_SECONDS } from './config.ts';
import * as schema from './schema.ts';

export function createAuth(pool: Pool, env: Record<string,string|undefined> = process.env) {
  const config=authEnvironment(env);
  const omitTokens = () => ({accessToken:null,refreshToken:null,idToken:null,accessTokenExpiresAt:null,refreshTokenExpiresAt:null});
  return betterAuth({
    appName:'Rastro',baseURL:config.url,basePath:'/api/auth',secret:config.secret,trustedOrigins:[config.url],
    database:drizzleAdapter(drizzle(pool),{provider:'pg',schema,transaction:true}),
    emailAndPassword:{enabled:false},
    socialProviders:config.googleConfigured ? {google:{clientId:config.clientId!,clientSecret:config.clientSecret!,prompt:'select_account'}} : {},
    session:{expiresIn:SESSION_SECONDS,updateAge:SESSION_UPDATE_SECONDS,cookieCache:{enabled:false}},
    account:{accountLinking:{enabled:false},storeStateStrategy:'database',encryptOAuthTokens:true},
    advanced:{database:{generateId:()=>randomUUID()},useSecureCookies:false,defaultCookieAttributes:{httpOnly:true,sameSite:'lax'}},
    databaseHooks:{
      user:{create:{before:async data=>({data:{...data,name:neutralAlias(),image:null}})},
        update:{before:async data=>({data:{...data,...('name' in data ? {name:neutralAlias()} : {}),image:null}})}},
      account:{create:{before:async data=>({data:{...data,...omitTokens()}})},update:{before:async data=>({data:{...data,...omitTokens()}})}},
    },
    logger:{disabled:true},
  });
}
export type RastroAuth = ReturnType<typeof createAuth>;
let instance: RastroAuth | undefined;
export function getAuth() { return instance ??= createAuth(getDatabase()); }
