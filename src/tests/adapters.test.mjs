import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../cli/main.mjs';

const temporaryRoot = path.join(projectRoot, '.local', 'tests');
fs.mkdirSync(temporaryRoot, {recursive:true,mode:0o700});

test('existing MR safety/regression suite, with synthetic GitLab only and author preservation', t => {
  const root=fs.mkdtempSync(path.join(temporaryRoot,'mr-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const result=spawnSync('python3',['-B',path.join(projectRoot,'src/tests/test_mr_review.py')],{
    cwd:root,env:{...process.env,TMPDIR:root,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',maxBuffer:4*1024*1024,
  });
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stderr,/Ran \d+ tests/);
  t.diagnostic(result.stderr.match(/Ran \d+ tests/)[0]);
});

test('Git comparison through CLI preserves same/different/error using only project-local repositories',t=>{
  const root=fs.mkdtempSync(path.join(temporaryRoot,'git-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const work=path.join(root,'work'); const remote=path.join(root,'remote.git'); const templates=path.join(root,'templates'); fs.mkdirSync(templates);
  const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_'))),TOOLKIT_STATE:path.join(root,'state.json'),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_TEMPLATE_DIR:templates,BASH_ENV:'/dev/null'};
  function git(args,cwd=root){const r=spawnSync('git',args,{cwd,env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);}
  git(['init','--bare',remote]); git(['init','--initial-branch=main',work]);
  git(['config','user.name','Fixture'],work); git(['config','user.email','fixture@example.invalid'],work);
  fs.writeFileSync(path.join(work,'data.txt'),'first'); git(['add','data.txt'],work);git(['commit','-m','fixture'],work);
  git(['remote','add','origin',remote],work);git(['push','-u','origin','main'],work);
  function cli(args){const r=spawnSync(process.execPath,[path.join(projectRoot,'toolkit'),...args],{cwd:work,env,encoding:'utf8'});return {...r,output:JSON.parse(r.stdout)};}
  assert.equal(cli(['init','--yes']).status,0);
  const same=cli(['run','mr','compare-refs']);assert.equal(same.status,0,same.stdout);assert.equal(same.output.status,'same');
  fs.writeFileSync(path.join(work,'data.txt'),'second');git(['add','data.txt'],work);git(['commit','-m','second'],work);
  const different=cli(['run','mr','compare-refs']);assert.equal(different.status,1,different.stdout);assert.equal(different.output.ok,true);assert.equal(different.output.status,'different');
  fs.renameSync(remote,`${remote}.offline`);
  const failed=cli(['run','mr','compare-refs']);assert.equal(failed.status,2,failed.stdout);assert.equal(failed.output.ok,false);
});

test('Skill generator uses an explicit isolated root and never overwrites or auto-registers its draft',t=>{
  const root=fs.mkdtempSync(path.join(temporaryRoot,'generator-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const env={...process.env,TOOLKIT_STATE:path.join(root,'state.json'),HOME:root,PYTHONDONTWRITEBYTECODE:'1',BASH_ENV:'/dev/null'};
  function cli(args){const r=spawnSync(process.execPath,[path.join(projectRoot,'toolkit'),...args],{cwd:root,env,encoding:'utf8'});return {...r,output:JSON.parse(r.stdout)};}
  assert.equal(cli(['init','--yes']).status,0);
  const destination=path.join(root,'drafts');fs.mkdirSync(destination);const input=path.join(root,'request.json');
  fs.writeFileSync(input,JSON.stringify({name:'fixture',kind:'workflow',description:'A quoted task: "fixture"',root:destination}));
  const args=['run','skill-maintenance','new-skill','--input',input];
  const preview=cli([...args,'--dry-run']);assert.equal(preview.status,0,preview.stdout);assert(!fs.existsSync(path.join(destination,'fixture')));
  const created=cli([...args,'--confirm',preview.output.data.confirmation]);assert.equal(created.status,0,created.stdout);
  assert.match(created.output.stdout,/For high-risk or complex Skills/);
  assert.match(created.output.stdout,/toolkit run skill-maintenance validate-skills/);
  const file=path.join(destination,'fixture/SKILL.md');const before=fs.readFileSync(file,'utf8');
  assert.match(before,/^name: fixture$/m);assert(before.includes('workflow'));
  assert.equal(JSON.parse(before.match(/^description: (.+)$/m)[1]),'A quoted task: "fixture"');
  const repeated=cli([...args,'--confirm',preview.output.data.confirmation]);assert.equal(repeated.output.ok,false);assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal(cli(['list','--json']).output.data.tools.length,11);
  const copy=path.join(root,'maintainer-copy');fs.cpSync(path.join(projectRoot,'src/tools/skill-maintenance'),copy,{recursive:true});
  const missing=spawnSync('bash',[path.join(copy,'scripts/new.sh'),'--name','no-root','--kind','workflow','--description','fixture'],{cwd:root,env,encoding:'utf8'});
  assert.notEqual(missing.status,0);assert.match(missing.stderr,/root/);
});

test('Skill validator discovers exact-ID names in flat and toolkit layouts without prefix filtering',t=>{
  const root=fs.mkdtempSync(path.join(temporaryRoot,'validator-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const creator=path.join(root,'creator');fs.mkdirSync(path.join(creator,'scripts'),{recursive:true});
  // Stub only the external validator; this test covers our discovery and name checks.
  fs.writeFileSync(path.join(creator,'scripts/quick_validate.py'),'# Offline discovery fixture\n');
  const script=path.join(projectRoot,'src/tools/skill-maintenance/scripts/validate.sh');
  const env={...process.env,SKILL_CREATOR_DIR:creator,TMPDIR:root,HOME:root,BASH_ENV:'/dev/null',PYTHONDONTWRITEBYTECODE:'1'};
  const run=(args)=>spawnSync('bash',[script,...args],{cwd:root,env,encoding:'utf8',maxBuffer:4*1024*1024});
  const body=(name)=>`---\nname: ${name}\ndescription: Offline fixture\nmetadata:\n  domain: engineering-toolkit\n  kind: workflow\n  template-version: "1"\n---\n# Fixture\n\nContent.\n`;
  const flat=path.join(root,'flat'),nested=path.join(root,'nested');
  for(const dir of [path.join(flat,'plain'),path.join(nested,'module','plain')]){
    fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),body('plain'));
  }
  for(const target of [flat,nested,path.join(flat,'plain'),path.join(flat,'plain','SKILL.md')]){
    const result=run(['--strict',target]);assert.equal(result.status,0,result.stdout+result.stderr);
    assert.match(result.stdout,/Checked: 1 skill\(s\); errors: 0; warnings: 0/);
  }
  assert.equal(run([path.join(flat,'plain'),'--strict']).status,0);
  assert.equal(run([flat,'--strict',nested]).status,2);
  const bundled=run([]);assert.equal(bundled.status,0,bundled.stdout+bundled.stderr);
  assert.match(bundled.stdout,/Checked: 11 skill\(s\); errors: 0/);
  for(const id of ['code','mr','redmine'])assert(bundled.stdout.includes(`/${id}/SKILL.md`));
  const cliEnv={...env,TOOLKIT_STATE:path.join(root,'state.json')};
  const cli=args=>spawnSync(process.execPath,[path.join(projectRoot,'toolkit'),...args],{cwd:root,env:cliEnv,encoding:'utf8',maxBuffer:4*1024*1024});
  assert.equal(cli(['init','--yes']).status,0);
  const input=path.join(root,'validate.json');fs.writeFileSync(input,JSON.stringify({path:path.join(flat,'plain'),strict:true}));
  const strict=cli(['run','skill-maintenance','validate-skills','--input',input]);
  assert.equal(strict.status,0,strict.stdout+strict.stderr);
  assert.match(JSON.parse(strict.stdout).stdout,/Checked: 1 skill\(s\); errors: 0; warnings: 0/);
  const invalid=spawnSync(process.execPath,[path.join(projectRoot,'toolkit'),'run','skill-maintenance','validate-skills','--input',input],{
    cwd:root,env:{...cliEnv,SKILL_CREATOR_DIR:path.join(root,'missing')},encoding:'utf8',
  });
  assert.notEqual(invalid.status,0);assert.match(JSON.parse(invalid.stdout).stderr,/quick validator not found/);
  const wrong=path.join(flat,'wrong');fs.mkdirSync(wrong);fs.writeFileSync(path.join(wrong,'SKILL.md'),body('plain'));
  const duplicate=run([flat]);assert.equal(duplicate.status,1);assert.match(duplicate.stderr,/duplicate skill name/);
  assert.match(duplicate.stderr,/does not match directory/);
  const empty=path.join(root,'empty');fs.mkdirSync(empty);assert.equal(run([empty]).status,2);
});

test('personal activity filters message event time, reports invalid records and rejects linked sources',t=>{
  const root=fs.mkdtempSync(path.join(temporaryRoot,'activity-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const script=path.join(projectRoot,'src/tools/personal-work/scripts/pi-activity.py');
  const missing=spawnSync('python3',['-B',script,'--start','2026-01-01','--end','2026-01-01'],{encoding:'utf8'});
  assert.notEqual(missing.status,0);
  assert.match(missing.stderr,/--root/);
  const sessions=path.join(root,'sessions');
  const group=path.join(sessions,'repository'); fs.mkdirSync(group,{recursive:true});
  const file=path.join(group,'session.jsonl');
  fs.writeFileSync(file,[
    {type:'session',id:'fixture',timestamp:'2025-12-31T00:00:00Z'},
    {type:'message',timestamp:'2025-12-31T23:59:59Z',message:{role:'user',content:'outside-before'}},
    {type:'message',timestamp:'2026-01-01T01:00:00Z',message:{role:'user',content:'Review the test fixture'}},
    {type:'message',timestamp:'2026-01-02T00:00:00Z',message:{role:'user',content:'outside-after'}},
  ].map(JSON.stringify).join('\n'));
  const args=['-B',script,'--start','2026-01-01','--end','2026-01-01','--root',sessions,'--timezone','UTC'];
  const result=spawnSync('python3',args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout);
  assert.equal(data.session_count,1);
  assert.equal(data.days[0].sessions[0].prompts[0],'Review the test fixture');
  assert.equal(data.coverage.complete,true);
  assert(!result.stdout.includes('outside-before')); assert(!result.stdout.includes('outside-after'));
  const shifted=spawnSync('python3',[...args.slice(0,-1),'Asia/Shanghai'],{encoding:'utf8'});assert.equal(shifted.status,0,shifted.stderr);
  assert.deepEqual(JSON.parse(shifted.stdout).days[0].sessions[0].prompts,['outside-before','Review the test fixture']);
  fs.appendFileSync(file,'\n'+JSON.stringify({type:'message',message:{role:'user',content:'undated-private'}}));
  const outside=path.join(root,'outside.jsonl'); fs.writeFileSync(outside,'outside-secret'); fs.symlinkSync(outside,path.join(group,'linked.jsonl'));
  const partial=spawnSync('python3',args,{encoding:'utf8'}); assert.equal(partial.status,0,partial.stderr);
  const incomplete=JSON.parse(partial.stdout); assert.equal(incomplete.coverage.complete,false);
  assert.equal(incomplete.coverage.errors.length,2); assert.equal(incomplete.session_count,1);
  assert(!partial.stdout.includes('outside-secret')); assert(!partial.stdout.includes('undated-private'));
});
