import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {bridge, getAccounts, initialState, poll, provider, smsMode, validateConfig, verifyLine} from './fishing-sms-worker.mjs';

const root = path.join(process.env.LOCALAPPDATA || '.', 'FishingAcademy', 'Beeper');
const workerFile = path.join(root, 'worker-state.dpapi');
const bridgeFile = path.join(root, 'bridge-access.dpapi');
const beeperFile = path.join(root, 'beeper-access.dpapi');
const healthFile = path.join(root, 'worker-health.json');

function dpapi(bytes, method) {
  const script = [
    '$ErrorActionPreference="Stop"',
    'Add-Type -AssemblyName System.Security',
    '$buffer=New-Object IO.MemoryStream',
    '[Console]::OpenStandardInput().CopyTo($buffer)',
    '$result=[Security.Cryptography.ProtectedData]::'+method+'($buffer.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::OpenStandardOutput().Write($result,0,$result.Length)',
  ].join(';');
  return execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], {
    input: bytes, maxBuffer: 32*1024*1024, stdio: ['pipe','pipe','pipe'], windowsHide:true,
  });
}

function atomic(file, bytes) {
  const temp = file+'.'+randomUUID()+'.tmp';
  const fd = fs.openSync(temp,'wx',0o600);
  try {
    fs.writeFileSync(fd,bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp,file);
}

function loadSecret(file) {
  if (!fs.existsSync(file)) throw new Error('WORKER_SETUP_INCOMPLETE');
  return dpapi(fs.readFileSync(file),'Unprotect').toString('utf8');
}

function saveState(state) {
  atomic(workerFile, dpapi(Buffer.from(JSON.stringify(state),'utf8'),'Protect'));
}

function health(result) {
  atomic(healthFile, JSON.stringify({at:new Date().toISOString(),...result}));
}

function safeFailure(error) {
  return /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'WORKER_UNAVAILABLE';
}

async function main() {
  if (process.platform!=='win32' || !process.env.LOCALAPPDATA) throw new Error('WINDOWS_CURRENT_USER_REQUIRED');
  const [command='check',accountId,line,mode] = process.argv.slice(2);
  if (!['accounts','configure','check','once','watch'].includes(command)) throw new Error('INVALID_COMMAND');
  const beeperToken = loadSecret(beeperFile);
  fs.mkdirSync(root,{recursive:true});
  if(command==='accounts') {
    const accounts=await getAccounts(beeperToken);
    const sms=accounts.filter(smsMode);
    for(const account of sms) {
      process.stdout.write(JSON.stringify({accountId:account.accountID,network:account.bridge.type,
        status:account.status,ownPhone:account.user?.phoneNumber||null})+'\n');
    }
    if(sms.length===0) process.stdout.write('No supported SMS accounts found.\n');
    return;
  }
  if (command==='configure') {
    const config=validateConfig({accountId,line,mode,startAt:new Date().toISOString()});
    verifyLine(config,await provider(config,beeperToken).accounts());
    if (fs.existsSync(workerFile)) {
      const existing=JSON.parse(loadSecret(workerFile)).binding;
      if (existing.accountId!==accountId || existing.line!==line || existing.mode!==mode) {
        throw new Error('EXISTING_WORKER_BINDING_CONFLICT');
      }
    } else {
      saveState(initialState(config));
    }
    if (!fs.existsSync(bridgeFile)) {
      atomic(bridgeFile,dpapi(Buffer.from(randomBytes(32).toString('base64url')),'Protect'));
    }
    const sha256=createHash('sha256').update(loadSecret(bridgeFile),'utf8').digest('hex');
    process.stdout.write('Verified account binding. Railway bridge SHA-256 '+sha256+'\n');
    return;
  }
  const config=validateConfig(JSON.parse(loadSecret(workerFile)).binding);
  const beeper=provider(config,beeperToken);
  const post=bridge(config,loadSecret(bridgeFile));
  if (command==='check') {
    verifyLine(config,await beeper.accounts());
    await post('active');
    process.stdout.write('Verified receiving account, own line, transport and Fishing bridge authentication.\n');
    return;
  }
  do {
    try {
      // Reload the last durable transaction even after a partial failed pass.
      const state=JSON.parse(loadSecret(workerFile));
      const counts=await poll({config,beeper,post,state,save:saveState});
      health({ok:true,...counts});
      if (command==='once') process.stdout.write('Poll complete. Ingested '+counts.ingested+', accepted by Beeper '+counts.accepted+'.\n');
    } catch(error) {
      health({ok:false,error:safeFailure(error)});
      if (command==='once') throw error;
    }
    if (command==='watch') await delay(60_000);
  } while (command==='watch');
}

// An OS-owned singleton prevents concurrent writers. A crashed worker releases the named pipe.
// No commands, data or secrets are accepted on this pipe.
const guard=net.createServer(socket=>socket.destroy());
try {
  if (process.platform!=='win32') throw new Error('WINDOWS_CURRENT_USER_REQUIRED');
  const name=createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,20);
  await new Promise((resolve,reject)=>{
    guard.once('error',()=>reject(new Error('WORKER_ALREADY_RUNNING')));
    guard.listen('\\\\.\\pipe\\FishingAcademySms-'+name, resolve);
  });
  await main();
} catch(error) {
  process.stderr.write(safeFailure(error)+'\n');
  process.exitCode=1;
} finally {
  guard.close();
}
