import { readFile,readdir,mkdtemp,rm,realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname,basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
const root=await realpath(tmpdir());const dir=await mkdtemp(join(root,'discord-full-bounded-'));const file=join(dir,'unit.db');
try{
 const db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
 for(const r of(await readdir('prisma/migrations',{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) db.exec(await readFile(`prisma/migrations/${r.name}/migration.sql`,'utf8'));
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('foreign key failure');db.close();
 const tests=(await readdir('tests')).filter(x=>x.endsWith('.test.js')).sort().map(x=>'tests/'+x);
 const env={...process.env,DATABASE_URL:'file:'+file.replaceAll('\\','/'),GUILD_ID:'',BOT_TOKEN:'',BOT_API_SECRET:'',MINIMAX_API_KEY:'',OPENROUTER_API_KEY:'',NODE_ENV:'test',API_URL:'http://127.0.0.1:1',JWT_SECRET:'isolated-suite-jwt-secret-with-at-least-32-characters',WEBHOOK_ENCRYPTION_KEY:'31'.repeat(32)};
 console.log('All '+tests.length+' unit files; isolated SQLite; test concurrency2; operational credentials removed.');
 const r=spawnSync(process.execPath,['--test','--test-concurrency=2',...tests],{env,stdio:'inherit',windowsHide:true});process.exitCode=r.status??1;
}finally{const actual=await realpath(dir);if(dirname(actual)!==root||!basename(actual).startsWith('discord-full-bounded-'))throw Error('unsafe cleanup');await rm(actual,{recursive:true,force:true});}
