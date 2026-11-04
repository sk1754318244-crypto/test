import {randomBytes,randomInt} from 'node:crypto';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {passwordHash} from './auth-worker.ts';
import {AUTH_SCHEMA} from './auth-schema.ts';
const root=new URL('../private/',import.meta.url),file=new URL('网站管理员账号.txt',root);
const lower='abcdefghjkmnpqrstuvwxyz',upper='ABCDEFGHJKMNPQRSTUVWXYZ',digits='23456789',symbols='!@#$%_-';
const sample=(alphabet:string,length:number)=>Array.from({length},()=>alphabet[randomInt(alphabet.length)]).join('');
let username:string,password:string;
try{
 const text=await readFile(file,'utf8'),match=text.match(/账号：(yq_admin_[a-z2-9]{12})\r?\n密码：([^\r\n]+)/);
 if(!match || (await stat(file)).mode&0o077)throw new Error('管理员文件格式或权限不正确，停止操作。');
 username=match[1]!;password=match[2]!;
}catch(error){
 if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
 username='yq_admin_'+sample(lower+digits,12);
 do{password=sample(lower+upper+digits+symbols,24);}while(![lower,upper,digits,symbols].every(group=>[...password].some(char=>group.includes(char))));
 await writeFile(file,'远擎电商数据管理 — 专用管理员账号\n登录网址：https://yuanqing888.pages.dev/\n账号：'+username+'\n密码：'+password+'\n\n同一浏览器自动保持登录，访问时按日续期；普通账号仍为 12 小时。\n主动退出、清除 Cookie、更换浏览器或设备、账号被停用、长期未访问或浏览器清理后，需要重新登录。\n请单独保管此文件，不要分发给普通用户。\n',{mode:0o600,flag:'wx'});
}
const salt=randomBytes(16).toString('hex'),hash=await passwordHash(password,salt);
const sql=AUTH_SCHEMA+`\nINSERT INTO auth_users(username,salt,password_hash,iterations,enabled) VALUES('${username}','${salt}','${hash}',100000,1) ON CONFLICT(username) DO NOTHING;\nINSERT INTO auth_admins(username) VALUES('${username}') ON CONFLICT(username) DO NOTHING;\n`;
await writeFile(new URL('auth-admin-import.sql',root),sql,{mode:0o600});
console.log('专用管理员账号已准备好：private/网站管理员账号.txt；导入 SQL 只含密码哈希。重复运行保留原账号密码。');
