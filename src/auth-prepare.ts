import {readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {passwordHash} from './auth-worker.ts';
import {AUTH_SCHEMA} from './auth-schema.ts';
const root=new URL('../private/',import.meta.url);
const files=(await readdir(root)).filter(name=>/^网站账号密码-200组-.*\.txt$/.test(name));
if(files.length!==1)throw new Error('private/ 中需要有一份唯一的 200 组账号密码清单。');
const source=new URL(files[0]!,root);
if((await stat(source)).mode&0o077)throw new Error('账号密码文件需要仅当前用户可读写（600）。');
const content=await readFile(source,'utf8');
const accounts=[...content.matchAll(/账号：(yq_[a-z2-9]{12})\r?\n\s*密码：([^\r\n]+)/g)].map(m=>({username:m[1]!,password:m[2]!}));
if(accounts.length!==200 || new Set(accounts.map(a=>a.username)).size!==200)throw new Error('账号清单数量或唯一性检查失败。');
let sql=AUTH_SCHEMA+'\n';
for(const account of accounts){
 const salt=randomBytes(16).toString('hex'),hash=await passwordHash(account.password,salt);
 sql+=`INSERT INTO auth_users(username,salt,password_hash,iterations,enabled) VALUES('${account.username}','${salt}','${hash}',100000,1) ON CONFLICT(username) DO NOTHING;\n`;
}
await writeFile(new URL('auth-import.sql',root),sql,{mode:0o600});
console.log('已为 200 个账号生成独立盐值和密码哈希：private/auth-import.sql。明文密码未写入 SQL。重复导入保留已有账号。');
