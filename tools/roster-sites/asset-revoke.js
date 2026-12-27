import {readFile,mkdir,writeFile,unlink,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';

export async function revokeAsset(request,config,domain,backupRoot) {
 const a=request.args||{};
 if(!request.chatId||a.confirm!=='true'||!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(domain||'')||!a.fileName||path.basename(a.fileName)!==a.fileName||!/^[a-f0-9]{64}$/.test(a.expectedHash||'')) throw Error('Exact domain, fileName, expectedHash and confirm=true required');
 const directory=path.join(await realpath(config.wwwPath),domain,'assets');
 if(await realpath(directory)!==directory) throw Error('Linked asset directories are not allowed');
 const file=path.join(directory,a.fileName);
 if(!(await lstat(file)).isFile()) throw Error('Regular asset file required');
 const body=await readFile(file);
 const hash=createHash('sha256').update(body).digest('hex');
 if(hash!==a.expectedHash) throw Error('Asset changed; refusing revocation');
 const backupId=randomUUID();
 const backup=path.join(backupRoot,backupId);
 await mkdir(backup,{recursive:true,mode:0o700});
 await writeFile(path.join(backup,'content'),body,{flag:'wx',mode:0o600});
 await writeFile(path.join(backup,'receipt.json'),JSON.stringify({domain,fileName:a.fileName,hash,revokedAt:new Date().toISOString()},null,2),'utf8');
 if(createHash('sha256').update(await readFile(file)).digest('hex')!==hash) throw Error('Concurrent asset change; refusing revocation');
 await unlink(file);
 return {ok:true,action:'asset-revoke',domain,fileName:a.fileName,backupId,hash,url:`https://${domain}/assets/${a.fileName}`};
}
