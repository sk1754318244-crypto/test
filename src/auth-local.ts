import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,chmodSync,readFileSync} from 'node:fs';
import {AUTH_SCHEMA} from './auth-schema.ts';
import type {AuthDatabase,AuthStatement} from './auth-worker.ts';
export function sqliteAuth(db:DatabaseSync):AuthDatabase{
 const prepare=(sql:string,values:(string|number|null)[]=[]):AuthStatement=>({
  bind:(...args)=>prepare(sql,args),
  async first<T>(){return (db.prepare(sql).get(...values) as T) || null;},
  async run(){return db.prepare(sql).run(...values);},
  async execute(){const statement=db.prepare(sql);return {results:statement.columns().length?statement.all(...values) as Record<string,unknown>[]:(statement.run(...values),[])};},
 } as AuthStatement);
 return {prepare,batch:async statements=>{
  db.exec('BEGIN');
  try{const result=[];for(const statement of statements)result.push(await (statement as AuthStatement&{execute:()=>Promise<{results:Record<string,unknown>[]}>}).execute());db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
 }};
}
export function localAuth(){
 const root=new URL('../private/',import.meta.url);mkdirSync(root,{recursive:true,mode:0o700});
 const path=new URL('auth.sqlite',root),db=new DatabaseSync(path);chmodSync(path,0o600);
 db.exec('PRAGMA foreign_keys=ON');db.exec(AUTH_SCHEMA);
 const seed=new URL('auth-import.sql',root);if(existsSync(seed))db.exec(readFileSync(seed,'utf8'));
 const adminSeed=new URL('auth-admin-import.sql',root);if(existsSync(adminSeed))db.exec(readFileSync(adminSeed,'utf8'));
 return sqliteAuth(db);
}
