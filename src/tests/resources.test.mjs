import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from '../cli/main.mjs';
import { actionContract, loadTool } from '../core/registry.mjs';

test('all 11 portable snapshots have declared local references and no copied private installation paths',()=>{
  const root=path.join(projectRoot,'src/tools');
  const ids=fs.readdirSync(root).sort();
  assert.equal(ids.length,11);
  let resources=0;
  for(const id of ids){
    const tool=loadTool(path.join(root,id));
    assert.equal(tool.definition.id,id);
    assert.match(tool.definition.title,/^[\x20-\x7e]+$/,id);
    assert.match(tool.definition.description,/^[\x20-\x7e]+$/,id);
    const skill=fs.readFileSync(path.join(tool.root,tool.definition.skill),'utf8');
    assert.equal(tool.definition.skill,'SKILL.md');
    for(const [entry, {resource}] of Object.entries(tool.definition.entries ?? {})){
      assert.equal(resource,`references/${entry}.md`,`${id} ${entry}`);
    }
    assert.match(skill,new RegExp(`^name: ${id}$`,'m'));
    for(const key of ['domain','kind','template-version']) assert.match(skill,new RegExp(`^  ${key}: \\S`,'m'),`${id}: metadata ${key}`);
    assert(!fs.existsSync(path.join(tool.root,`example-app-${id}`)));
    assert(tool.definition.resources.every(resource=>!resource.startsWith('example-app-')));
    for(const action of Object.values(tool.definition.actions)) {
      assert.match(action.description,/^[\x20-\x7e]+$/,id);
      if(action.script)assert(tool.definition.resources.includes(action.script),`${id}: ${action.script}`);
    }
    assert.equal(Object.hasOwn(tool.definition,'aliases'),false);
    assert.equal(tool.definition.manualOnly,/^disable-model-invocation: true$/m.test(skill));
    for(const relative of tool.definition.resources){
      resources++;
      const file=path.join(tool.root,relative);
      const text=fs.readFileSync(file,'utf8');
      assert(!text.includes('/home/'),`${id}/${relative}: private installation path`);
      if(!relative.endsWith('.md')) continue;
      assert(!text.includes('StrictHostKeyChecking=no'),relative);
      assert(!/curl\s+-k\b/.test(text),relative);
      for(const match of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)){
        const target=match[2].split('#')[0];
        if(!target || /^[a-z]+:/.test(target)) continue;
        assert(fs.existsSync(path.resolve(path.dirname(file),target)),`${id}/${relative}: broken link ${target}`);
        const resolved=path.relative(tool.root,path.resolve(path.dirname(file),target));
        assert(tool.definition.resources.includes(resolved),`${id}: undeclared linked resource ${resolved}`);
      }
    }
  }
  assert.equal(resources,80);
});

test('bundled action guidance uses the CLI instead of direct script invocation',()=>{
  const text=relative=>fs.readFileSync(path.join(projectRoot,relative),'utf8');
  const redmine=text('src/tools/redmine/SKILL.md');
  const definition=loadTool(path.join(projectRoot,'src/tools/redmine')).definition;
  for(const action of Object.keys(definition.actions)) assert(redmine.includes(`\`${action}\``),action);
  for (const [entry, { resource }] of Object.entries(definition.entries)) {
    assert.equal(resource, `references/${entry}.md`);
  }
  for (const path of ['references/textile.md','references/create-plan-template.md']) assert(definition.resources.includes(path),path);
  assert.match(redmine,/toolkit resource redmine references\/issue-writes\.md/);
  assert.doesNotMatch(redmine,/toolkit run redmine issue-create --input/);
  const bug=text('src/tools/redmine/references/create-bug.md');
  assert.deepEqual(bug.match(/^h2\. .+$/gm),['h2. 一、Bug 现象','h2. 二、Bug 重现步骤','h2. 三、日志','h2. 四、测试环境']);
  assert.match(bug,/同一失败构建/);
  assert.match(bug,/预览并取得批准/);
  const writes=text('src/tools/redmine/references/issue-writes.md')+text('src/tools/redmine/references/issue-writes/create.md');
  for(const name of ['create','update','delete']) {
    assert(writes.includes(`toolkit run redmine ${name} --input`));
  }
  assert.match(writes,/失败、超时或结果不明时先查询远端/);
  assert(redmine.includes('toolkit info redmine')); assert(!redmine.includes('{skillDir}/cli.js'));
  const mr=text('src/tools/mr/references/review/script-usage.md');
  for(const action of ['mr-collect','mr-snapshot']) assert(mr.includes(`toolkit run gitlab ${action}`),action);
  for(const action of ['preview','record-approval','publish']) assert(mr.includes(`toolkit run mr ${action}`),action);
  assert(!mr.includes('python3 "$SCRIPT"')); assert(mr.includes('CLI 确认摘要'));
  const maintenance=text('src/tools/skill-maintenance/SKILL.md');
  assert(maintenance.includes('toolkit run skill-maintenance new-skill'));
  assert(maintenance.includes('toolkit run skill-maintenance validate-skills'));
  assert(!maintenance.includes('./tools/skill-maintenance/skill-maintenance/scripts/'));
  const description=text('src/tools/mr/references/description.md');
  assert(description.includes('toolkit run mr compare-refs'));
  assert(description.includes('toolkit run mr update-description'));
  assert(!description.includes('bash <skill-dir>/scripts/'));
  const gitlabUpdate=text('src/tools/mr/references/description/gitlab-update.md');
  assert(gitlabUpdate.includes('toolkit run mr update-description'));
  const gitlabComment=text('src/tools/gitlab/references/comment.md');
  assert(gitlabComment.includes('toolkit run gitlab comment'));
  assert(gitlabComment.includes('toolkit info gitlab comment.reply'));
  const gitCommit=text('src/tools/git/references/commit.md');
  assert(gitCommit.includes('toolkit run git inspect'));
  const summary=text('src/tools/personal-work/references/summary.md');
  const mainline=text('src/tools/personal-work/references/summary/mainline.md');
  assert(mainline.includes('toolkit run personal-work merged-stats'));
  assert(mainline.includes('sourceCoverage: not-verified'));
  assert(!summary.includes('git log --author=') && !mainline.includes('git log --author='));
  assert(summary.includes('references/summary/mainline.md') || summary.includes('summary/mainline.md'));
  const rebase=text('src/tools/git/references/rebase.md');
  for(const field of ['expectedBranch','expectedBase','expectedOriginal','expectedSemantic']) assert(rebase.includes(field),field);
  assert(redmine.includes('当前指派') && redmine.includes('timezone'));
});

test('literal toolkit calls in bundled guidance point to current modules, resources and actions',()=>{
  const root=path.join(projectRoot,'src/tools');
  const definitions=Object.fromEntries(fs.readdirSync(root).map(id=>[id,loadTool(path.join(root,id)).definition]));
  function walk(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      if(entry.isDirectory()) walk(file);
      else if(entry.name.endsWith('.md')){
        const body=fs.readFileSync(file,'utf8');
        for(const match of body.matchAll(/toolkit (skill|info|resources?|run) ([a-z][a-z0-9-]*)(?: ([a-zA-Z0-9][a-zA-Z0-9._/-]*))?/g)){
          const [call,command,id,arg]=match, definition=definitions[id];
          assert(Object.hasOwn(definitions,id),`${file}: ${call}`);
          if(command==='skill') assert(definition.skill,`${file}: ${call}`);
          if(command==='skill' && arg) assert(Object.hasOwn(definition.entries ?? {},arg),`${file}: ${call}`);
          if(command==='resource' && arg) assert(definition.resources.includes(arg),`${file}: ${call}`);
          if((command==='run' || command==='info') && arg) {
            assert.doesNotThrow(() => actionContract(definition, arg), `${file}: ${call}`);
          }
        }
      }
    }
  }
  walk(root);walk(path.join(projectRoot,'src/skills'));
});

test('test credential guidance allows agent calls without exposing shared outputs',()=>{
  for(const file of ['src/skills/engineering-toolkit/SKILL.md','src/skills/engineering-toolkit/references/keepass-credentials.md']){
    const guide=fs.readFileSync(path.join(projectRoot,file),'utf8');
    assert.match(guide,/用户授权的测试凭据可写入 Pi 会话、工具调用和命令参数/);
    assert.match(guide,/其他凭据不得写入命令参数或工具调用/);
    assert.match(guide,/共享文件和普通日志/);
    assert.doesNotMatch(guide,/没有安全传递方式时停止/);
  }
});

test('bundled guidance does not distribute fixed credentials or instruct account guessing',()=>{
  const root=path.join(projectRoot,'src','tools');
  for(const id of fs.readdirSync(root)){
    const tool=loadTool(path.join(root,id));
    for(const resource of tool.definition.resources.filter(file=>file.endsWith('.md'))){
      const guide=fs.readFileSync(path.join(tool.root,resource),'utf8');
      assert.doesNotMatch(guide,/^## 测试环境常用凭据$/m,resource);
      assert.doesNotMatch(guide,/`\s*(?:admin|administrator|root|test)\s*\/\s*[^`]+`/i,resource);
      assert.doesNotMatch(guide,/固定测试凭据|按顺序尝试/,resource);
    }
  }
  assert.match(fs.readFileSync(path.join(root,'api-test/SKILL.md'),'utf8'),/普通记录和共享文件不得包含真实凭据/);
});

test('generic build guidance does not prescribe a project-specific toolchain',()=>{
  const guide=fs.readFileSync(path.join(projectRoot,'src/tools/development/SKILL.md'),'utf8');
  assert(!guide.includes('./docker/build/bootstrap'));
  assert(guide.includes('按项目实际工具链和任务授权'));
  assert(guide.includes('用户禁止编译时跳过'));
});

test('generic review, test-plan and work-summary guidance do not hard-code project rules',()=>{
  const guide=file=>fs.readFileSync(path.join(projectRoot,file),'utf8');
  const review=guide('src/tools/mr/references/review.md');
  assert(!review.includes('./cppstyle.py --ignore e001'));
  assert(review.includes('仅在用户授权覆盖时运行'));
  assert(review.includes('toolkit run gitlab mr-snapshot'));
  assert(review.includes('toolkit resource mr references/review/comment-publishing.md'));
  assert(!review.includes('toolkit run mr publish'));
  const template=guide('src/tools/redmine/references/create-plan-template.md');
  assert(!template.includes('MeterSphere'));
  assert(template.includes('尚未确认的阈值标记待确认'));
  const summary=guide('src/tools/personal-work/references/summary.md');
  assert(!/ExampleApp|Example Support|ExampleCorp/.test(summary));
  assert(summary.includes('分类规则不明时标记待确认'));
  assert(!summary.startsWith('---'));
  assert(!summary.includes('GET <REDMINE_BASE_URL>'));
  assert(summary.includes('toolkit run redmine read'));
  assert(summary.includes('classificationId'));
  assert(summary.includes('不通过原始 API 读取'));
});

test('published content guidance points to one shared format reference',()=>{
  const guide=file=>fs.readFileSync(path.join(projectRoot,file),'utf8');
  const sharedPath='src/skills/engineering-toolkit/references/published-content-format.md';
  const shared=guide(sharedPath);
  for(const rule of ['结论前置','35 字','嵌套列表','需确认：','交付前检查']) assert(shared.includes(rule),rule);
  assert(guide('src/skills/engineering-toolkit/references/document-format.md').includes('[对外发布正文格式](published-content-format.md)'));
  assert(guide('src/skills/engineering-toolkit/SKILL.md').includes('[对外发布正文格式](references/published-content-format.md)'));
  for(const file of [
    'src/tools/gitlab/references/comment.md',
    'src/tools/mr/references/comments.md',
    'src/tools/mr/references/review.md',
    'src/tools/mr/references/description.md',
    'src/tools/redmine/SKILL.md',
    'src/tools/redmine/references/draft-reply.md',
    'src/tools/redmine/references/create-task.md',
    'src/tools/redmine/references/create-bug.md',
    'src/tools/redmine/references/create-plan.md',
    'src/tools/redmine/references/issue-writes.md',
    'src/tools/personal-work/references/timesheet.md',
    'src/tools/personal-work/references/timesheet/registration.md',
  ]) assert(guide(file).includes('references/published-content-format.md'),file);
});
