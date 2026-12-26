import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { toolkitJson, toolkitRun } from '../client.mjs';

const MiB = 1024 * 1024;
const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const id = value => Number.isSafeInteger(value) && value > 0;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function need(condition, message) { if (!condition) throw new Error(message); }
function utf8(bytes) { need(isUtf8(bytes), 'Git returned non-UTF-8 metadata'); return bytes.toString('utf8'); }

export const usage = '/mr-fix-review [--repo <URL> | --mr <URL>] [--base <ref>] [--target <ref>] [--notes <id,id,...>] [--model <provider/id[:thinking]>] [--prompt <text>]\n/mr-fix-review --commit <ref>[,<ref>...] [--model <provider/id[:thinking]>]\n/mr-fix-review --local [--base <ref>] [--target <ref>] [--model <provider/id[:thinking]>]\n/mr-fix-review 处理 <ref> [<ref> ...] commit\n--prompt 接收其后的全部文本作为补充审核要求，须放在参数末尾';
function parseCommitRefs(value) {
  const refs=value.split(',').filter(Boolean);
  need(refs.length && refs.every(ref=>!ref.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(ref)), usage);
  const unique=[...new Set(refs)];
  need(unique.length===refs.length, 'Duplicate commit refs');
  return unique;
}
function parseModelRef(value) {
  need(value && !value.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(value), usage);
  const slash=value.indexOf('/');
  const rest=slash>0?value.slice(slash+1):'';
  need(slash>0 && rest && !rest.startsWith(':') && !rest.endsWith(':'), 'Invalid --model; expected <provider>/<model>[:<thinking>]');
  return value;
}
export function parseArgs(raw) {
  let input=raw.trim();
  const result = { notes: [] };
  const promptMatch=/(^|\s)--prompt(?=\s|$)/.exec(input);
  if (promptMatch) {
    const start=promptMatch.index+promptMatch[1].length;
    const prompt=input.slice(start+'--prompt'.length).replace(/\r\n?/g,'\n').trim();
    need(prompt && prompt.length<=16000 && !/\u0000/.test(prompt), 'Invalid prompt text; --prompt must be last and at most 16000 characters');
    result.prompt=prompt;
    input=input.slice(0,promptMatch.index).trim();
  }
  const natural=/^(?:处理|审阅|审核|审查)\s+(.+?)\s+commit(?:\s*的修改)?$/i.exec(input);
  if (natural) {
    const refs=natural[1].split(/(?:\s|,|，|和)+/).filter(Boolean);
    need(refs.length && refs.every(ref=>!ref.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(ref)), usage);
    const unique=[...new Set(refs)];
    need(unique.length===refs.length, 'Duplicate commit refs');
    result.commits=unique;
    return result;
  }
  const args=input?input.split(/\s+/):[];
  const seen = new Set();
  while (args.length) {
    const flag = args.shift();
    if (flag === '--local') {
      need(!seen.has(flag), usage); seen.add(flag); result.local=true; continue;
    }
    const value = args.shift();
    need(['--commit','--repo','--mr','--base','--target','--notes','--model'].includes(flag) && !seen.has(flag) && value && !value.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(value), usage);
    seen.add(flag);
    if (flag === '--notes') {
      need(/^[1-9]\d*(?:,[1-9]\d*)*$/.test(value), 'Invalid note IDs');
      result.notes = value.split(',').map(Number);
      need(result.notes.every(id) && new Set(result.notes).size === result.notes.length, 'Invalid or repeated note IDs');
    } else if (flag === '--commit') result.commits=parseCommitRefs(value);
    else if (flag === '--model') result.model=parseModelRef(value);
    else result[flag.slice(2)] = value;
  }
  need(!result.commits || !(result.local || result.repo || result.mr || result.base || result.target || result.notes.length), '--commit is a local review and cannot be combined with MR, local range or notes options');
  need(!(result.local && (result.repo || result.mr || result.notes.length)), '--local cannot be combined with MR options or --notes');
  need(!(result.repo && result.mr), 'Specify --repo or --mr, not both');
  return result;
}

// Git objects, not checkout: no hooks, smudge filters, symlink traversal or writes to the source repository.
function git(cwd, signal, args, { input, maxBuffer = 16 * MiB, allow = [] } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-replace-objects','--no-optional-locks','-c','protocol.allow=never',...args], {
      cwd, signal, timeout: 120000, maxBuffer, encoding: 'buffer',
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    }, (error, stdout) => {
      if (error && !allow.includes(error.code)) reject(new Error(`Git ${args[0]} failed (${signal?.aborted ? 'cancelled' : error.code ?? 'terminated'})`));
      else resolve({ bytes: stdout, code: error?.code ?? 0 });
    });
    // A rejected command may close stdin before consuming the batch.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}
async function text(cwd, signal, args, opts) { return utf8((await git(cwd, signal, args, opts)).bytes).replace(/\n$/, ''); }
async function commit(cwd, signal, ref) {
  const value = await text(cwd, signal, ['rev-parse','--verify','--end-of-options',`${ref}^{commit}`]);
  need(sha.test(value), 'Invalid commit SHA'); return value;
}
async function ancestor(cwd, signal, base, target) {
  return (await git(cwd, signal, ['merge-base','--is-ancestor',base,target], { allow:[1] })).code === 0;
}
async function commitLog(cwd, signal, base, target) {
  const fields=records((await git(cwd, signal, ['log','-z','--reverse','--format=%H%x00%B','--no-merges',`${base}..${target}`])).bytes);
  need(fields.length%2===0,'Invalid Git commit log');
  const commits=[];
  for(let i=0;i<fields.length;i+=2) {
    need(sha.test(fields[i]),'Invalid Git commit log');
    commits.push({commit:fields[i],message:fields[i+1]});
  }
  return commits;
}

function projectUrl(raw) {
  let url;
  try {
    const scp = /^(?:[^@\s/:]+@)?([A-Za-z0-9.-]+):([^\s]+)$/.exec(raw);
    url = new URL(scp && !raw.includes('://') ? `https://${scp[1]}/${scp[2]}` : raw);
    if (url.protocol === 'ssh:' && !url.port && !url.password) url = new URL(`https://${url.hostname}${url.pathname}`);
  } catch { throw new Error('Unsupported Git remote address; configure an unambiguous HTTPS or SSH remote'); }
  need(url.protocol === 'https:' && !url.search && !url.hash && url.host, 'Unsupported Git remote address');
  const parts = url.pathname.replace(/\/$/, '').replace(/\.git$/, '').split('/').slice(1);
  need(parts.length >= 2 && parts.every(part => /^[A-Za-z0-9_.-]+$/.test(part) && !['.','..'].includes(part)), 'Invalid GitLab project path');
  return `https://${url.host}/${parts.join('/')}`;
}
function explicitRepo(raw) {
  let url;
  try { url=new URL(raw); } catch { throw new Error('Expected a canonical HTTPS project URL'); }
  need(url.protocol==='https:' && !url.username && !url.password && !url.search && !url.hash, 'Expected a canonical HTTPS project URL without credentials');
  return projectUrl(raw);
}
function mrUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Expected a canonical HTTPS MR URL'); }
  const match = /^(\/.+)\/-\/merge_requests\/([1-9]\d*)\/?$/.exec(url.pathname);
  need(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && match, 'Expected a canonical HTTPS MR URL');
  const repo = projectUrl(`${url.origin}${match[1]}`);
  const iid = Number(match[2]); need(id(iid), 'Invalid MR IID');
  return { repo, iid, url:`${repo}/-/merge_requests/${iid}`, host:url.host };
}

export async function localScope(cwd, signal, options) {
  need(!['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE'].some(key=>process.env[key]), 'Ambiguous Git environment; start from the repository working directory');
  const repo = fs.realpathSync(await text(cwd, signal, ['rev-parse','--show-toplevel']));
  const head = await commit(repo, signal, 'HEAD');
  const branch = await text(repo, signal, ['symbolic-ref','--quiet','--short','HEAD'], { allow:[1] });
  const partial = await git(repo, signal, ['config','--get-regexp','^(extensions\\.partialclone|remote\\..*\\.promisor)$'], {allow:[1]});
  need(partial.code === 1, 'Partial Git clone is not supported; no objects will be fetched');
  if (options.commits) {
    const shas=[];
    for (const ref of options.commits) {
      const value=await commit(repo,signal,ref);
      need(!shas.includes(value),'Duplicate commit in --commit');
      shas.push(value);
    }
    let oldest,newest;
    for (const candidate of shas) {
      let isAncestorOfAll=true,isDescendantOfAll=true;
      for (const other of shas) {
        if (candidate===other) continue;
        if (!await ancestor(repo,signal,candidate,other)) isAncestorOfAll=false;
        if (!await ancestor(repo,signal,other,candidate)) isDescendantOfAll=false;
      }
      if (isAncestorOfAll) oldest=candidate;
      if (isDescendantOfAll) newest=candidate;
    }
    need(oldest && newest,'--commit refs must form one linear ancestry chain');
    const parents=(await text(repo,signal,['rev-list','--parents','-n','1',oldest])).split(' ');
    need(parents.length===2 && parents[0]===oldest && sha.test(parents[1]), '--commit range requires the oldest commit to have exactly one parent; root, merge or missing-parent commits are not supported');
    const base=parents[1];
    return {repo,head,branch,base,target:newest,commits:await commitLog(repo,signal,base,newest),localMode:'commit'};
  }
  if (options.local) {
    let base,target=options.target?await commit(repo,signal,options.target):head;
    if (options.base) base=await commit(repo,signal,options.base);
    else {
      need(branch,'Detached HEAD requires --base <ref> for --local review');
      const remote=await text(repo,signal,['config','--get',`branch.${branch}.remote`],{allow:[1]});
      const merge=await text(repo,signal,['config','--get',`branch.${branch}.merge`],{allow:[1]});
      need(remote && merge && merge.startsWith('refs/heads/'),'Current branch has no upstream remote branch; specify --base <ref>');
      try { base=await commit(repo,signal,'@{upstream}'); }
      catch { throw new Error('Current branch upstream is unavailable; fetch or specify --base <ref>'); }
    }
    return {repo,head,branch,base,target,commits:await commitLog(repo,signal,base,target),localMode:'branch'};
  }
  need(branch, 'Detached HEAD is not supported for MR review; use --commit or --local for local review');
  const target = options.target ? await commit(repo, signal, options.target) : head;
  const base = options.base ? await commit(repo, signal, options.base) : undefined;
  const configured = async key => {
    const value = await text(repo, signal, ['config','--get-all',`branch.${branch}.${key}`], {allow:[1]});
    need(!value.includes('\n'), 'Ambiguous upstream configuration'); return value;
  };
  const remote = await configured('remote'), merge = await configured('merge');
  const source = merge ? merge.replace(/^refs\/heads\//,'') : branch;
  need(!merge || merge.startsWith('refs/heads/'), 'Upstream is not a source branch');
  const explicit = options.mr ? mrUrl(options.mr) : undefined;
  const selectedProject=explicit?.repo ?? (options.repo ? explicitRepo(options.repo) : undefined);
  const availableRemotes=(await text(repo,signal,['remote'])).split('\n').filter(Boolean);
  if (!availableRemotes.length) {
    need(selectedProject, 'No GitLab project mapping; specify --repo <URL>, --mr <URL> or use --commit/--local');
    return {repo,head,branch,source:branch,target,base,project:selectedProject,explicit};
  }
  const remotes=remote?[remote]:availableRemotes;
  need(remotes.every(r=>r!=='.'&&!r.startsWith('-')&&availableRemotes.includes(r)), 'No usable GitLab remote mapping');
  const projects=new Set();
  for (const name of remotes) {
    for (const url of (await text(repo,signal,['remote','get-url','--all',name])).split('\n')) projects.add(projectUrl(url));
  }
  if (selectedProject) need(projects.has(selectedProject), 'MR project does not match the source remote (cross-project forks are not supported)');
  else need(projects.size===1, 'Multiple remote projects; specify --repo <URL> or --mr <URL>');
  return {repo,head,branch,source,target,base,project:selectedProject??[...projects][0],explicit};
}

function matchMr(item, scope) {
  need(item && typeof item === 'object' && typeof item.source_branch === 'string' && typeof item.state === 'string', 'Invalid MR listing item');
  if (item.source_branch !== scope.source || item.state !== 'opened') return false;
  need(id(item.source_project_id) && id(item.target_project_id) && id(item.iid), 'MR listing lacks project identity');
  if (item.source_project_id !== item.target_project_id) return false;
  const parsed = mrUrl(item.web_url);
  need(parsed.repo === scope.project && parsed.iid === item.iid, 'MR listing project or IID mismatch');
  return true;
}

export async function collectMr(pi, ctx, state, scope, directory, signal) {
  const call = async (module, action, input, timeout, callSignal = signal) => {
    const file = path.join(directory,'request.json');
    fs.writeFileSync(file, JSON.stringify(input), {mode:0o600});
    try { return await toolkitRun(pi,state,scope.repo,module,action,file,callSignal,timeout); }
    finally { fs.unlinkSync(file); }
  };
  for (const module of ['gitlab','code']) {
    const info = await toolkitJson(pi,state,scope.repo,['info',module],signal);
    need(info?.id === module && info.available === true, `Toolkit module unavailable: ${module}`);
  }
  let selected = scope.explicit, projectId;
  if (!selected) {
    const matches = [], seen = new Set();
    const listingSignal = AbortSignal.any([signal,AbortSignal.timeout(300000)]);
    // shortcut: 5,000 opened MRs maximum; do not infer uniqueness from partial pages.
    for (let page=1; ;page++) {
      need(page<=50, 'MR listing exceeds the supported pagination limit');
      const items = await call('gitlab','mr-list',{repo:scope.project,page,perPage:100},60000,listingSignal);
      need(Array.isArray(items) && items.length<=100, 'Invalid MR page');
      for (const item of items) {
        need(id(item?.id) && !seen.has(item.id), 'MR listing changed or repeated a page');
        seen.add(item.id);
        if (matchMr(item,scope)) matches.push(item);
      }
      if (items.length<100) break;
    }
    need(matches.length, 'No opened MR for this source branch; specify --mr if necessary');
    let chosen = matches[0];
    if (matches.length>1) {
      need(ctx.hasUI, 'Multiple opened MRs; specify --mr <URL>');
      const choices = matches.map(item=>`${mrUrl(item.web_url).url} → ${String(item.target_branch??'').replace(/[\u0000-\u001f\u007f]/g,' ')}`);
      const choice = await ctx.ui.select('Select the MR for this branch',choices,{signal});
      need(choice && choices.includes(choice), 'MR selection cancelled');
      chosen=matches[choices.indexOf(choice)];
    }
    selected=mrUrl(chosen.web_url); projectId=chosen.target_project_id;
  }
  const result = await call('gitlab','mr-collect',{url:selected.url},660000);
  const data = result?.data, snap = data?.snapshot, mr = data?.mr;
  need(result?.ok===true && data?.complete===true && ['commits','discussions','notes'].every(name=>data.sources?.[name]?.complete===true), 'MR collection incomplete');
  need(snap && ['base_sha','start_sha','head_sha'].every(key=>sha.test(snap[key])) && ['host','project_id','iid','base_sha','start_sha','head_sha'].every(key=>snap[key]===data.current_snapshot?.[key]), 'MR snapshot changed or invalid');
  need(mr && mrUrl(mr.web_url).url===selected.url && mr.state==='opened' && mr.source_branch===scope.source && id(mr.source_project_id) && mr.source_project_id===mr.target_project_id && mr.project_id===mr.target_project_id && mr.iid===selected.iid && snap.host===selected.host && snap.project_id===String(mr.project_id) && snap.iid===String(selected.iid) && (!projectId || projectId===mr.project_id), 'MR identity/source branch changed or does not match local repository');
  need(Array.isArray(data.comments) && Array.isArray(data.commits) && typeof data.finished_at==='string' && Number.isFinite(Date.parse(data.finished_at)), 'Invalid MR evidence');
  const notes = new Set();
  for (const note of data.comments) {
    need(id(note?.id) && !notes.has(note.id) && typeof note.body==='string', 'Invalid or duplicated MR comment'); notes.add(note.id);
  }
  return data;
}

function records(bytes) {
  if (!bytes.length) return [];
  const value=utf8(bytes); need(value.endsWith('\0'),'Incomplete Git records'); return value.slice(0,-1).split('\0');
}
function safePath(file) {
  need(file && !/[\\\u0000-\u001f\u007f]/.test(file) && file.split('/').every(part=>part && !['.','..','.git'].includes(part.toLowerCase())), 'Unsupported unsafe Git path');
  return file;
}
async function tree(repo, signal, ref) {
  const entries = records((await git(repo,signal,['ls-tree','-r','-l','-z','--full-tree',ref])).bytes);
  need(entries.length<=100000,'Git tree exceeds supported file count');
  const map=new Map();
  for (const entry of entries) {
    const match=/^(\d{6}) (blob|commit) ([0-9a-f]+) +([0-9]+|-)\t([\s\S]+)$/.exec(entry);
    need(match && sha.test(match[3]),'Invalid Git tree entry');
    const [,mode,type,oid,length,file]=match; safePath(file);
    need(!map.has(file),'Duplicate Git tree path');
    const size=length==='-'?null:Number(length);
    need((type==='commit' && mode==='160000' && size===null) || (type==='blob' && ['100644','100755','120000'].includes(mode) && Number.isSafeInteger(size) && size>=0),'Unsupported Git tree entry');
    map.set(file,{file,mode,oid,size});
  }
  return map;
}

export async function comparison(scope, data, options, signal) {
  const {repo,target}=scope, base=scope.base??data.snapshot.head_sha, local=Boolean(options.commits||options.local);
  if (!local) {
    const remote=data.snapshot.head_sha;
    need(options.notes.every(note=>data.comments.some(item=>item.id===note)), 'A requested note ID is not present in the MR');
    need(await ancestor(repo,signal,remote,target) || (options.target && options.base && await ancestor(repo,signal,target,remote)), 'Local commits and MR head are not in the supported history; no fetch/rebase performed');
    if (options.base) need(await ancestor(repo,signal,data.snapshot.base_sha,base),'Explicit BASE is outside the MR history');
  }
  need(await ancestor(repo,signal,base,target), 'BASE is not an ancestor of TARGET');
  if (base===target) return {base,target,changes:[]};
  need(!await text(repo,signal,['rev-list','--merges','--max-count=1',`${base}..${target}`]), 'Merge commits in the review range are not supported');
  const changes=[], parts=records((await git(repo,signal,['diff','--name-status','-z','--no-ext-diff','--no-textconv','--ignore-submodules=none','--find-renames',base,target,'--'])).bytes);
  for (let i=0;i<parts.length;) {
    const status=parts[i++], first=safePath(parts[i++]);
    need(/^(?:[ADMT]|[RC]\d{1,3})$/.test(status),'Unsupported change type');
    const renamed=/^[RC]/.test(status), second=renamed?safePath(parts[i++]):first;
    changes.push({id:String(changes.length+1),status,oldPath:status==='A'?null:first,newPath:status==='D'?null:second});
  }
  return {base,target,changes};
}

export class Evidence {
  constructor(repo) {
    const temp=fs.realpathSync(os.tmpdir());
    const relative=path.relative(repo,temp);
    need(relative==='..'||relative.startsWith(`..${path.sep}`)||path.isAbsolute(relative),'TMPDIR must be outside the source repository');
    this.directory=fs.mkdtempSync(path.join(temp,'toolkit-mr-fix-review-'));
    this.target=path.join(this.directory,'target');
    this.before=path.join(this.directory,'before');
    this.files=new Map();
    this.directories=new Set(['']);
    this.size=0;
    this.mkdir(this.target); this.mkdir(this.before);
  }
  mkdir(dir) {
    const relative=path.relative(this.directory,dir);
    if (this.directories.has(relative)) return;
    this.mkdir(path.dirname(dir)); fs.mkdirSync(dir,{mode:0o700}); this.directories.add(relative);
  }
  write(name, value) {
    const file=path.join(this.directory,safePath(name)), bytes=Buffer.isBuffer(value)?value:Buffer.from(value);
    // shortcut: materialize at most 1 GiB; report oversized snapshots, not partial success.
    need(this.size+bytes.length<=1024*MiB,'Snapshot exceeds 1 GiB');
    this.mkdir(path.dirname(file)); fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});
    this.files.set(name,{size:bytes.length,digest:hash(bytes)}); this.size+=bytes.length;
    return file;
  }
  json(name,value) { return this.write(name,JSON.stringify(value,null,2)+'\n'); }
  verify() {
    need(fs.lstatSync(this.directory).isDirectory() && fs.realpathSync(this.directory)===this.directory,'Review directory changed; preserved for inspection');
    const visited=new Set();
    const walk=(parent,relative)=>{
      for (const entry of fs.readdirSync(parent,{withFileTypes:true})) {
        const name=relative?`${relative}/${entry.name}`:entry.name, full=path.join(parent,entry.name);
        if(entry.isDirectory() && this.directories.has(name)) {visited.add(name);walk(full,name);}
        else if(entry.isFile() && this.files.has(name) && fs.lstatSync(full).size===this.files.get(name).size && hash(fs.readFileSync(full))===this.files.get(name).digest) visited.add(name);
        else throw new Error('Review evidence changed; preserved for inspection');
      }
    };
    walk(this.directory,'');
    need(visited.size===this.files.size+this.directories.size-1,'Review evidence missing; preserved for inspection');
  }
  cleanup() { this.verify(); fs.rmSync(this.directory,{recursive:true}); }
}

async function materialize(evidence, repo, signal, folder, entries, changed, omissions) {
  let batch=[], bytes=0;
  const flush=async()=>{
    if(!batch.length)return;
    const output=(await git(repo,signal,['cat-file','--batch'],{input:batch.map(e=>e.oid).join('\n')+'\n',maxBuffer:32*MiB})).bytes;
    let offset=0;
    for(const entry of batch) {
      const end=output.indexOf(10,offset);
      need(end>=offset && output.subarray(offset,end).toString('ascii')===`${entry.oid} blob ${entry.size}`,'Git blob batch mismatch');
      offset=end+1; const content=output.subarray(offset,offset+entry.size); offset+=entry.size;
      need(content.length===entry.size && output[offset++]===10,'Truncated Git blob');
      evidence.write(`${folder}/${entry.file}`,content);
      if(changed.has(entry.file) && (!isUtf8(content) || content.includes(0) || content.subarray(0,100).toString().startsWith('version https://git-lfs.github.com/spec/v1'))) omissions.push({folder,path:entry.file,reason:'changed binary or LFS pointer',changed:true});
    }
    need(offset===output.length,'Unexpected Git blob output'); batch=[];bytes=0;
  };
  for (const entry of entries) {
    signal.throwIfAborted();
    if(!['100644','100755'].includes(entry.mode) || entry.size>16*MiB) {
      omissions.push({folder,path:entry.file,reason:'symlink, submodule or file over 16 MiB',changed:changed.has(entry.file)}); continue;
    }
    if(batch.length>=256 || bytes+entry.size>16*MiB) await flush();
    batch.push(entry); bytes+=entry.size;
  }
  await flush();
}

export async function prepareEvidence(pi,state,scope,data,options,range,evidence,signal) {
  const {repo}=scope, {base,target,changes}=range;
  const old=new Set(changes.map(c=>c.oldPath).filter(Boolean)), newer=new Set(changes.map(c=>c.newPath).filter(Boolean));
  const targetTree=await tree(repo,signal,target), baseTree=await tree(repo,signal,base);
  need([...old].every(file=>baseTree.has(file)) && [...newer].every(file=>targetTree.has(file)),'Changed paths missing in Git trees');
  const diff=(await git(repo,signal,['diff','--no-ext-diff','--no-textconv','--ignore-submodules=none','--no-color','--full-index','--find-renames',base,target,'--'])).bytes;
  need(diff.length,'No reviewable diff'); evidence.write('diff.patch',diff);
  evidence.json(options.commits||options.local?'commit.json':'mr.json',data);
  const review=await toolkitJson(pi,state,repo,['skill','code','review'],signal);
  need(review?.id==='code' && typeof review.content==='string','Invalid review guidance');
  let guidance=review.content;
  if ([...old,...newer].some(file=>/\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inl|ipp)$/i.test(file))) {
    for (const [module,resource] of [['code','references/review/cpp.md'],['code','references/cpp/style.md'],['code','references/cpp/shell-tools.md']]) {
      const result=await toolkitJson(pi,state,repo,['resource',module,resource],signal);
      need(result?.encoding==='utf8' && typeof result.content==='string','Invalid C/C++ review guidance'); guidance+=`\n\n${result.content}`;
    }
  }
  evidence.write('instructions.md',guidance);
  const omissions=[];
  await materialize(evidence,repo,signal,'target',targetTree.values(),newer,omissions);
  await materialize(evidence,repo,signal,'before',[...old].map(file=>baseTree.get(file)),old,omissions);
  evidence.json('changes.json',{base,target,changes,focusNotes:options.notes,omissions});
  return omissions;
}

export async function currentScope(scope,signal) {
  return {head:await commit(scope.repo,signal,'HEAD'),branch:await text(scope.repo,signal,['symbolic-ref','--quiet','--short','HEAD'],{allow:[1]})};
}
