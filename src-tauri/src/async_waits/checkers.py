"""App-owned read-only adapters. SPEC is supplied by the typed native target."""
import concurrent.futures
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.parse


def result(status, summary):
    return {"status": status, "summary": summary[:1200]}


def executable(name):
    # Explicit locations work in the GUI process as well as interactive shells.
    for directory in (Path.home() / '.local/bin', Path('/opt/homebrew/bin'), Path('/usr/local/bin'), Path('/usr/bin')):
        path = directory / name
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    raise RuntimeError('required CLI unavailable')


def run(name, args):
    env = {**os.environ, 'PATH': os.pathsep.join(str(p) for p in (Path.home() / '.local/bin', Path('/opt/homebrew/bin'), Path('/usr/local/bin'), Path('/usr/bin'), Path('/bin')))}
    proc = subprocess.run([executable(name), *args], capture_output=True, text=True, timeout=20, env=env)
    if proc.returncode:
        # Do not expose raw CLI output (which may contain authentication details).
        detail = (proc.stdout + proc.stderr).lower()
        if any(s in detail for s in ('unauthorized', 'token expired', 'please login', 'permission denied', '401', '403')):
            raise PermissionError('login or access required')
        raise RuntimeError('read-only CLI query failed')
    return proc.stdout


def gitlab(spec, query):
    project = urllib.parse.quote(spec['project'], safe='')
    pipeline = spec['pipeline']
    data = query('gitlab-api', ['api', 'GET', f'projects/{project}/pipelines/{pipeline}'])
    data = json.loads(data)
    if data.get('id') != pipeline or data.get('sha') != spec['sha']:
        return result('needsAttention', 'GitLab pipeline 或提交已不匹配，请核对目标。')
    state = data.get('status', 'unknown')
    terminal = state in ('success', 'failed', 'canceled', 'skipped', 'manual')
    return result('ready' if terminal else 'waiting', f"GitLab {spec['project']} pipeline {pipeline}: {state}；{data.get('web_url', '')}")


GITLAB_CI_ACTIVE = {
    'created', 'pending', 'preparing', 'running', 'scheduled', 'waiting_for_resource',
}


def gitlab_pipeline_has_active_jobs(api, pipeline_id):
    # On a failed pipeline, created jobs may still be blocked behind the failure.
    # GitLab excludes superseded attempts so a running retry can keep the wait alive.
    for page in range(1, 11):
        jobs = api(f'pipelines/{pipeline_id}/jobs?include_retried=false&per_page=100&page={page}')
        if not isinstance(jobs, list):
            raise ValueError('invalid GitLab pipeline jobs')
        if any(job['status'] in GITLAB_CI_ACTIVE - {'created'} for job in jobs):
            return True
        if len(jobs) < 100:
            return False
    raise RuntimeError('GitLab jobs pagination incomplete')


def gitlab_merge_request_status(api, target):
    path = f'merge_requests/{target["iid"]}'
    mr = api(path)
    if (mr.get('iid') != target['iid'] or mr.get('sha', '').lower() != target['sha'].lower()
            or mr.get('target_branch') != target['targetBranch']):
        return 'needsAttention', '提交或目标分支与登记值不匹配'
    if mr.get('state') != 'opened':
        return 'needsAttention', f'MR 状态为 {mr.get("state", "unknown")}'
    if mr.get('has_conflicts'):
        return 'needsAttention', '合并冲突'
    if mr.get('draft') or mr.get('work_in_progress'):
        return 'needsAttention', 'MR 仍是草稿'
    if mr.get('blocking_discussions_resolved') is False:
        return 'needsAttention', '存在阻塞合并的未解决讨论'
    if (mr.get('user') or {}).get('can_merge') is False:
        return 'needsAttention', '当前 GitLab 身份没有合并权限'

    merge_state = mr.get('detailed_merge_status') or mr.get('merge_status')
    if merge_state in {
        'conflict', 'discussions_not_resolved', 'draft_status', 'merge_request_blocked',
        'need_rebase', 'requested_changes',
    }:
        return 'needsAttention', f'GitLab 合并阻塞：{merge_state}'

    pipeline = mr.get('head_pipeline')
    if pipeline is None:
        return 'waiting', '等待当前提交的 CI'
    pipeline_id = pipeline['id']
    if type(pipeline_id) is not int or pipeline_id <= 0:
        raise ValueError('invalid GitLab head pipeline ID')
    if pipeline.get('sha', '').lower() != target['sha'].lower():
        return 'needsAttention', '当前流水线未绑定登记的提交'
    ci_state = pipeline['status']
    if ci_state == 'failed' and gitlab_pipeline_has_active_jobs(api, pipeline_id):
        return 'waiting', f'CI #{pipeline_id} 仍有作业在执行或排队'
    if ci_state in GITLAB_CI_ACTIVE:
        return 'waiting', f'CI #{pipeline_id}：{ci_state}'
    ci_summary = f'CI #{pipeline_id} 通过'
    if ci_state in {'canceled', 'skipped'}:
        project = api('')
        required = project.get('only_allow_merge_if_pipeline_succeeds')
        skipped_allowed = (ci_state == 'skipped' and required is True
                           and project.get('allow_merge_on_skipped_pipeline') is True)
        if required is not False and not skipped_allowed:
            return 'needsAttention', f'CI #{pipeline_id}：{ci_state}，未确认项目允许合并'
        ci_summary = f'CI #{pipeline_id}：{ci_state}（项目允许）'
    elif ci_state != 'success':
        return 'needsAttention', f'CI #{pipeline_id}：{ci_state}'

    rules = api(f'{path}/approval_state')['rules']
    if not isinstance(rules, list):
        raise ValueError('invalid GitLab approval rules')
    unapproved = [
        rule for rule in rules if rule['approvals_required'] > 0 and rule['approved'] is not True
    ]
    if unapproved or merge_state in {'not_approved', 'approvals_syncing'}:
        return 'waiting', '等待 GitLab 审批'
    if merge_state in {
        'checking', 'unchecked', 'preparing', 'cannot_be_merged_recheck', 'ci_must_pass',
        'ci_still_running',
    }:
        return 'waiting', f'等待 GitLab 更新合并状态：{merge_state}'
    if merge_state not in {'mergeable', 'can_be_merged'}:
        return 'needsAttention', f'GitLab 合并状态：{merge_state or "unknown"}'
    return 'ready', f'{ci_summary}，审批和合并条件满足'


def gitlab_merge_ready(spec, query):
    project = urllib.parse.quote(spec['project'], safe='')

    def api(path):
        endpoint = f'projects/{project}' + (f'/{path}' if path else '')
        return json.loads(query('gitlab-api', ['api', 'GET', endpoint]))

    targets = spec['mergeRequests']
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(targets)) as pool:
        checks = list(pool.map(lambda target: gitlab_merge_request_status(api, target), targets))
    statuses = {status for status, _ in checks}
    status = next(state for state in ('needsAttention', 'waiting', 'ready') if state in statuses)
    summary = '；'.join(
        f'!{target["iid"]} {message}' for target, (_, message) in zip(targets, checks)
    )
    return result(status, f'GitLab {spec["project"]}：{summary}')


def github(spec, query):
    repo, sha = spec['repo'], spec['sha']
    api = lambda path: json.loads(query('gh', ['api', path]))
    pr = api(f'repos/{repo}/pulls/{spec["pr"]}')
    if pr.get('head', {}).get('sha') != sha:
        return result('ready', f'GitHub PR #{spec["pr"]} 已更新提交，原 CI 等待已结束，请查看最新提交。')
    checks = []
    for page in range(1, 21):
        data = api(f'repos/{repo}/commits/{sha}/check-runs?per_page=100&page={page}')
        checks.extend(data['check_runs'])
        if len(checks) >= data['total_count']:
            break
    else:
        raise RuntimeError('check pagination incomplete')
    statuses = api(f'repos/{repo}/commits/{sha}/status?per_page=100')
    # Combined status state covers every context, including contexts outside page 1.
    pending = any(c['status'] != 'completed' for c in checks) or statuses.get('state') == 'pending' and statuses.get('total_count', 0) > 0
    observed = bool(checks or statuses.get('total_count', 0))
    failures = [c['name'] for c in checks if c.get('conclusion') in ('failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale')]
    state = '等待检查' if pending or not observed else '失败或取消' if failures or statuses.get('state') in ('failure', 'error') else '已结束'
    return result('ready' if observed and not pending else 'waiting', f'GitHub {repo} PR #{spec["pr"]} CI {state}；https://github.com/{repo}/pull/{spec["pr"]}；失败项：' + ', '.join(failures[:10]))


def sdp(spec, query):
    service, env, callback = spec['service'], spec['environment'], spec['callback']
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        pipeline = pool.submit(query, 'smc', ['sdpcli', 'pipeline', 'get', service, callback, '-e', env, '--section', 'stages,error', '-o', 'json'])
        tasks = pool.submit(query, 'smc', ['services', 'show', service, '-e', env, '--section', 'tasks', '--wide'])
        obj, table = json.loads(pipeline.result()), tasks.result()
    if obj.get('errno', 0) != 0:
        return result('needsAttention', 'SDP 查询失败，请检查登录态或权限。')
    data = obj['data']
    if data.get('callback_id') != callback or data.get('git_version', {}).get('commit_id') != spec['sha']:
        return result('needsAttention', 'SDP 流水线或提交与登记目标不匹配。')
    state = str(data.get('tracking', {}).get('status') or data.get('result') or '').upper()
    table = re.sub(r'\x1b\[[0-9;]*m', '', table)
    rows = [next((line for line in table.splitlines() if task in line.split()), '') for task in spec['tasks']]
    healthy = sum(bool(re.search(r'\bRUNNING\b', row) and re.search(r'\bhealthy\b', row)) for row in rows)
    done = state in ('FAILED', 'FAILURE', 'ABORTED', 'CANCELED', 'CANCELLED', 'UNSTABLE') or state == 'SUCCESS' and healthy == len(rows)
    return result('ready' if done else 'waiting', f'SDP {service} ({env}) {callback}: {state}；指定实例健康 {healthy}/{len(rows)}。')


def seatalk(spec, query):
    cursor = spec['after']
    seen = {cursor}
    replies = []
    complete = True
    for _ in range(20):
        data = json.loads(query('bridge', ['conversation', 'read', '--ref', spec['reference'], '--after', cursor, '--limit', '100']))
        if data.get('ok') is False or data.get('error'):
            raise RuntimeError('Bridge read failed')
        complete = complete and data.get('historyComplete', data.get('complete', False))
        for message in data.get('messages', []):
            mid = message.get('messageId')
            if mid and mid not in seen and str(message.get('senderId')) != spec['excludeSender']:
                replies.append(mid)
            seen.add(mid)
        if not data.get('hasMore'):
            break
        following = data.get('cursor')
        if not following or following == cursor:
            raise RuntimeError('message pagination did not advance')
        cursor = following
    else:
        raise RuntimeError('message pagination incomplete')
    if replies:
        return result('ready', 'SeaTalk 原分支有新回复，消息 ID：' + ', '.join(replies[:10]) + '。请回读正文；外部回复不扩大任务授权。')
    return result('waiting', '原分支尚未发现他人新回复。' + ('' if complete else '本机历史覆盖不完整。'))


def main(spec, query=run):
    try:
        return {
            'gitlabCi': gitlab, 'gitlabMergeReady': gitlab_merge_ready, 'githubCi': github,
            'sdp': sdp, 'seatalk': seatalk,
        }[spec['type']](spec, query)
    except PermissionError:
        return result('needsAttention', '受控检查需要恢复登录态或访问权限。')
    except Exception:
        # Nonzero exit invokes the native bounded exponential backoff.
        raise RuntimeError('受控只读检查失败，请检查所需 CLI、连接或返回格式。') from None


if __name__ == '__main__':
    print(json.dumps(main(SPEC), ensure_ascii=False))
