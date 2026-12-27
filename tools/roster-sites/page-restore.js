import {readFile,writeFile,rename,realpath,rm} from 'node:fs/promises';
import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
export async function restorePage({args,chatId,config,backupRoot,db}) {
 if(!chatId||args.confirm!=='true'||!args.domain||!args.slug||args.slug==='home'||!/^[a-z0-9-]+$/.test(args.slug)||!/^[-a-f0-9]{36}$/.test(args.backupId||'')||!/^[a-f0-9]{64}$/.test(args.expectedHtmlHash||''))throw Error('Exact page identity, backupId, expectedHtmlHash and confirm=true required');
 const previous=JSON.parse(await readFile(path.join(backupRoot,args.backupId,'previous.json'),'utf8'));
 if(previous.domain!==args.domain||previous.slug!==args.slug)throw Error('Backup identity mismatch');
 const file=path.join(await realpath(config.wwwPath),args.domain,'data','pages.json');
 if(await realpath(file)!==file)throw Error('Linked page paths are not allowed');
 const original=await readFile(file,'utf8');const pages=JSON.parse(original);const current=pages.find(p=>p.slug===args.slug);
 if(!current||createHash('sha256').update(current.html).digest('hex')!==args.expectedHtmlHash)throw Error('Live page changed; refusing rollback');
 const updated=pages.filter(p=>p.slug!==args.slug);if(previous.page)updated.push(previous.page);
 const temporary=file+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify(updated,null,2)+'\n','utf8');
 try {
  if(await readFile(file,'utf8')!==original)throw Error('Concurrent change; rollback aborted');
  await rename(temporary,file);
 } finally { await rm(temporary,{force:true}); }
 const key=args.domain+'::'+args.slug;if(previous.page)await db.set('pages',key,previous.page);else await db.del('pages',key);
 return {ok:true,action:'page-restore',domain:args.domain,slug:args.slug,removed:!previous.page,reloadRequired:false};
}
