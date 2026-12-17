#!/usr/bin/env python3
"""Explicit, offline-file-driven model evaluation; never scans history or Harness state."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import time
import urllib.error
import urllib.parse
import urllib.request
from scoring import hit

COMPASS = 'https://compass.llm.shopee.io/compass-api/v1'

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def apply(text, raw):
    raw = raw.strip()
    if raw.startswith('```'):
        raw = raw.removeprefix('```json').removeprefix('```').strip().removesuffix('```').strip()
    data = json.loads(raw)
    edits = data['edits']
    if not isinstance(edits, list) or len(edits) > 8:
        raise ValueError('invalid edit list')
    located = []
    for edit in edits:
        before, after = edit['before'], edit['after']
        if not isinstance(before, str) or not before or not isinstance(after, str) or before == after or text.count(before) != 1:
            raise ValueError('invalid/nonunique before')
        start = text.index(before); end = start + len(before)
        if any(start < b and end > a for a, b, _ in located):
            raise ValueError('overlapping edits')
        located.append((start, end, after))
    for a, b, after in sorted(located, reverse=True):
        text = text[:a] + after + text[b:]
    return text

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cases', type=Path, required=True)
    parser.add_argument('--model', required=True)
    parser.add_argument('--base-url', default=COMPASS)
    parser.add_argument('--api-key-env', help='explicit environment variable for non-Compass services; omitted local services receive no key')
    parser.add_argument('--options', type=Path, help='provider-specific JSON request parameters')
    parser.add_argument('--system-file', type=Path, default=Path(__file__).resolve().parents[2] / 'src-tauri/src/input_correction.prompt.txt')
    parser.add_argument('--output', type=Path, required=True, help='new directory; never overwrite an old run')
    parser.add_argument('--timeout', type=float, default=8)
    parser.add_argument('--responses', type=Path, help='offline JSON array of synthetic {edits:[]} responses; no network')
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text())
    system = args.system_file.read_text()
    options = json.loads(args.options.read_text()) if args.options else {}
    fixtures = json.loads(args.responses.read_text()) if args.responses else None
    if not isinstance(cases, list) or not cases or len({c['id'] for c in cases}) != len(cases):
        raise ValueError('cases require unique ids')
    if fixtures is not None and len(fixtures) != len(cases):
        raise ValueError('fixture count must match cases')
    url = args.base_url.rstrip('/')
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ['http', 'https'] or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('invalid base URL')
    key_name = args.api_key_env or ('COMPASS_EXTERNAL_API_KEY' if url == COMPASS else None)
    key = os.environ.get(key_name, '') if key_name else ''
    if fixtures is None and key_name and not key:
        raise ValueError('required API key environment variable is unset')
    args.output.mkdir(parents=True, exist_ok=False)
    args.output.chmod(0o700)
    def save(name, value):
        path = args.output / name
        path.write_text(json.dumps(value, ensure_ascii=False, indent=2)); path.chmod(0o600)
    save('manifest.json', {'model':args.model, 'base_url':url, 'options':options, 'timeout':args.timeout,
        'cases_sha256':hashlib.sha256(args.cases.read_bytes()).hexdigest(),
        'system_sha256':hashlib.sha256(args.system_file.read_bytes()).hexdigest(),
        'concurrency':1, 'retries':0, 'offline':fixtures is not None,
        'note':'Raw model scoring, before application-native protections; prompts, labels and source text stay in explicit input files.'})
    # Keep byte-identical frozen inputs alongside the run, with private permissions.
    for name, source in [('cases.json', args.cases), ('system.txt', args.system_file)]:
        target = args.output / name
        target.write_bytes(source.read_bytes()); target.chmod(0o600)
    opener = urllib.request.build_opener(NoRedirect)
    rows = []
    for index, case in enumerate(cases):
        text = case['text']; expected = case.get('expected', [])
        for gold in expected:
            if text.count(gold['before']) != 1:
                raise ValueError('gold before must uniquely match source')
            gold['start'] = text.index(gold['before']); gold['end'] = gold['start'] + len(gold['before'])
        start = time.perf_counter(); row = {'id':case['id']}
        try:
            if fixtures is not None:
                data = {}; raw = json.dumps(fixtures[index], ensure_ascii=False)
            else:
                payload = {**({} if 'max_completion_tokens' in options else {'max_tokens':1024}), **options, 'model':args.model, 'stream':False,
                    'messages':[{'role':'system','content':system}, {'role':'user','content':json.dumps({'text':text, 'context':case.get('context','')},ensure_ascii=False)}]}
                headers = {'Content-Type':'application/json'}
                if key: headers['Authorization'] = 'Bearer ' + key
                request = urllib.request.Request(url + '/chat/completions', data=json.dumps(payload,ensure_ascii=False).encode(), headers=headers)
                with opener.open(request, timeout=args.timeout) as response:
                    body = response.read(1024*1024+1)
                if len(body) > 1024*1024: raise ValueError('response too large')
                data = json.loads(body); raw = data['choices'][0]['message']['content']
            row.update(seconds=time.perf_counter()-start, raw_output=raw, usage=data.get('usage'), returned_model=data.get('model'))
            corrected = apply(text,raw)
            row.update(ok=True, corrected=corrected, hits=[hit(text,corrected,g) for g in expected],
                control_changed=not expected and corrected != text)
        except Exception as error:
            # Do not print server bodies, URLs with credentials, or arbitrary exception strings.
            row.update(ok=False, seconds=time.perf_counter()-start, error=type(error).__name__, status=getattr(error,'code',None), hits=[False]*len(expected))
        rows.append(row)
        print(f'{index+1}/{len(cases)} {case["id"]}: '+('ok' if row['ok'] else row['error']),flush=True)
    save('results.json',rows)
    durations=sorted(r['seconds'] for r in rows)
    summary={'requests':len(rows),'success':sum(r['ok'] for r in rows),'correction_points':sum(len(c.get('expected',[])) for c in cases),
        'repaired':sum(sum(r['hits']) for r in rows),'control_changes':sum(r.get('control_changed',False) for r in rows),
        'p50':statistics.median(durations),'p95':durations[max(0,math.ceil(.95*len(durations))-1)],
        'reported_cost':sum((r.get('usage') or {}).get('price_cost',0) or 0 for r in rows),
        'usage_missing':sum(not r.get('usage') for r in rows)}
    save('summary.json',summary)
    print(json.dumps(summary,ensure_ascii=False))

if __name__ == '__main__':
    main()
