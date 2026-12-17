"""Fixed correction-point scoring with source-position alignment, not whole-message exact match."""
import difflib,re,unicodedata

SOFT=set('，,。?？“”\"\'‘’…!！:：；;()（）')
def norm(text,punctuation=False):
 return ''.join(c for c in text.casefold() if not c.isspace() and (punctuation or c not in SOFT))

def boundary(opcodes,pos):
 values=[]
 for tag,a,b,c,d in opcodes:
  if not a<=pos<=b:continue
  if tag=='equal':values.append(c+pos-a)
  elif a==b:values.extend([c,d])
  elif pos==a:values.append(c)
  elif pos==b:values.append(d)
  else:values.extend([c,d])
 return min(values),max(values)

def hit(original,corrected,gold):
 punct=gold['category']=='标点';opcodes=difflib.SequenceMatcher(None,original,corrected,autojunk=False).get_opcodes()
 for alternative in gold['alternatives']:
  before=gold['before']
  # Phrase-level acceptance also handles a longer, correctly repaired model edit.
  if norm(alternative,punct) in norm(corrected,punct) and norm(before,punct) not in norm(corrected,punct):return True
  start=0;end=len(before);after_end=len(alternative)
  while start<end and start<after_end and before[start]==alternative[start]:start+=1
  while end>start and after_end>start and before[end-1]==alternative[after_end-1]:end-=1;after_end-=1
  a=gold['start']+start;b=gold['start']+end
  left=boundary(opcodes,a)[0];right=boundary(opcodes,b)[1]
  actual=corrected[left:right];expected=alternative[start:after_end]
  if norm(actual,punct)==norm(expected,punct):return True
 return False

def changes(original,corrected):
 return [{'start':a,'end':b,'before':original[a:b],'after':corrected[c:d]} for tag,a,b,c,d in difflib.SequenceMatcher(None,original,corrected,autojunk=False).get_opcodes() if tag!='equal']

def protected_spans(text):
 return [(m.start(),m.end()) for m in re.finditer(r'[A-Za-z][A-Za-z0-9+.-]*://\S+|`[^`]*`|(?:^|\s)(?:~/|/Users/|\./)\S+|(?<!\w)--[A-Za-z][\w-]*|\b\d+(?:\.\d+)+\b',text)]

def classify(original,corrected,label):
 hits=[hit(original,corrected,gold) for gold in label['required']]
 result=[]
 for change in changes(original,corrected):
  a,b=change['start'],change['end'];before,after=change['before'],change['after']
  overlaps=lambda g:(a<g['end'] and b>g['start']) or (a==b and g['start']<=a<=g['end'])
  relevant=[i for i,g in enumerate(label['required']) if overlaps(g)]
  if any(unicodedata.category(c)=='Cf' and c not in before for c in after):kind='内容风险'
  elif re.findall(r'\d+(?:\.\d+)*',before)!=re.findall(r'\d+(?:\.\d+)*',after):kind='内容风险'
  elif any(a<end and b>start for start,end in protected_spans(original)):kind='受保护内容变化'
  elif relevant and all(hits[i] for i in relevant):kind='修复预标注错误'
  elif relevant:kind='预标注处未完整修复'
  elif norm(before)==norm(after):kind='额外格式调整'
  else:kind='额外文字修改'
  result.append(dict(change,kind=kind))
 return hits,result

def selfcheck():
 def gold(text,before,after,category='错词'):
  a=text.index(before);return {'before':before,'alternatives':[after],'category':category,'start':a,'end':a+len(before)}
 t='嗯, 急于 2.9.5 的分支提一个修复分支吧?';g=gold(t,'急于 2.9.5 的分支','基于 2.9.5 的分支')
 assert hit(t,t.replace('急于','基于'),g)
 assert not hit(t,t,g)
 # Repair is credited even if unrelated wording is also changed; extra changes remain visible.
 assert hit(t,t.replace('急于','基于').replace('分支提','分支创建'),g)
 t='修改了 broswer 的版本';g=gold(t,'broswer','browser');assert hit(t,t.replace('broswer','browser'),g)
 t='这个应该智能访问';g=gold(t,'智能','只能');assert hit(t,t.replace('智能','只能'),g)
 t='不想紧紧局限于14年的版本';g=gold(t,'不想紧紧局限','不想仅仅局限');assert hit(t,t.replace('紧紧','仅仅'),g)
 t='定一定计划';g=gold(t,t,'定一下计划');assert not hit(t,'定一\u200b定计划',g)
 t='这样的操作?。';g=gold(t,'操作?。','操作？','标点');assert hit(t,'这样的操作？',g);assert not hit(t,t,g)
 t='sample-conrtroller 的代码';g=gold(t,'sample-conrtroller','sample-controller');assert hit(t,'sample-controller 的代码',g)
 t='它应该不应该出现在会话里';g=gold(t,t,'它不应该出现在会话里');assert hit(t,'它不应该出现在会话里',g)
 print('10 scoring checks passed')

if __name__=='__main__':selfcheck()
