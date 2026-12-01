"""ctx.py reg <session_id> <title> <dump_file>   -> register one page file, print paging info
   ctx.py build <since_iso_utc> <out_dir> <label>  -> write one Markdown per session (events at/after since); label prefixes file names"""
import json,sys,os,re,collections
H=os.path.dirname(os.path.abspath(__file__)); MAN=os.path.join(H,'manifest.jsonl')
def load(f):
    s=open(f,encoding='utf-8').read()
    return json.loads(s[s.find('{"ccr"'):s.rfind('}')+1],strict=False)['ccr']
if sys.argv[1]=='reg':
    sid,title,f=sys.argv[2:5]; c=load(f); d=c.get('data',[])
    open(MAN,'a').write(json.dumps({'session':sid,'title':title,'file':os.path.abspath(f)},ensure_ascii=False)+'\n')
    print(json.dumps({'events':len(d),'oldest':min([e['created_at'] for e in d],default=None),
        'first_id':c.get('first_id'),'has_more':bool(c.get('has_more',False))})); sys.exit()
since,out,label=sys.argv[2],sys.argv[3],sys.argv[4]; os.makedirs(out,exist_ok=True)
RED=[(re.compile(p,re.S),r) for p,r in [
 (r'sk-[A-Za-z0-9_\-]{16,}','[伏せ字:APIキー]'),(r'AIza[0-9A-Za-z_\-]{30,}','[伏せ字:APIキー]'),
 (r'gh[pousr]_[A-Za-z0-9]{20,}','[伏せ字:トークン]'),(r'github_pat_[A-Za-z0-9_]{20,}','[伏せ字:トークン]'),
 (r'xox[baprs]-[A-Za-z0-9\-]{10,}','[伏せ字:トークン]'),(r'ya29\.[A-Za-z0-9_\-\.]{20,}','[伏せ字:トークン]'),
 (r'eyJ[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{5,}','[伏せ字:トークン]'),
 (r'-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----','[伏せ字:秘密鍵]'),
 (r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}','[伏せ字:メール]'),
 (r'(?<![\d\-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d\-])','[伏せ字:電話]'),(r'(?<!\d)0[789]0\d{8}(?!\d)','[伏せ字:電話]'),
 (r'(?i)((?:password|passwd|パスワード|暗証番号|secret|api[_ ]?key|token)\s*[:=：は]\s*)[^\s、。,"\'`]{4,}',r'\1[伏せ字]')]]
def red(t):
    for p,r in RED: t=p.sub(r,t)
    return t
SR=re.compile(r'<system-reminder>.*?</system-reminder>',re.S)
files=collections.defaultdict(list); titles={}
for l in open(MAN):
    r=json.loads(l); titles[r['session']]=r['title']
    if r['file'] not in files[r['session']]: files[r['session']].append(r['file'])
for sid,fl in files.items():
    ev={}
    for f in fl:
        for e in load(f).get('data',[]):
            k=[x for x in e if x!='created_at'][0]
            if k in('user','assistant') and e['created_at']>=since: ev[e[k].get('uuid') or id(e)]=(e['created_at'],k,e[k])
    L=[f"# {titles[sid]}（{label} 保存分）","",f"- セッションID: `{sid}`","- 種別: Claude Code","- 日時はUTC（日本時間は+9時間）","",
       "> ユーザーの発言とClaudeの返答の全文。ツール実行は1行要約、実行結果・内部思考は省略。3万文字超の貼り付けは中略。",
       "> メール・電話・APIキーらしき文字列は自動で伏せ字。",""]
    nu=na=0; last=None
    for ts,k,v in sorted(ev.values(),key=lambda x:x[0]):
        cat=v.get('internal_anthropic_catchall',{})
        if cat.get('parent_tool_use_id'): continue
        ct=(cat.get('message') or {}).get('content')
        texts=[];tools=[]
        for b in ([{'type':'text','text':ct}] if isinstance(ct,str) else (ct or [])):
            if not isinstance(b,dict): continue
            if b.get('type')=='text':
                t=SR.sub('',b.get('text','')).strip()
                if len(t)>30000: t=t[:20000]+f"\n\n…（中略：全{len(t)}文字）…\n\n"+t[-5000:]
                if t: texts.append(t)
            elif b.get('type')=='tool_use':
                i=b.get('input') or {}
                d=str(i.get('description') or i.get('file_path') or i.get('pattern') or i.get('query') or i.get('title') or '').replace('\n',' ')[:140]
                tools.append(f"- 🔧 `{b.get('name')}`"+(f" — {d}" if d else ''))
        att=[a.get('file_name') for a in cat.get('file_attachments',[]) if a.get('file_name')] if k=='user' else []
        if k=='user' and not texts and not att: continue
        if not texts and not tools: continue
        hd=ts[:16].replace('T',' ')+'Z'
        if k=='user':
            L+=["",f"## 👤 ユーザー（{hd}）",""]; nu+=1; last='user'
            if att: L+=['添付ファイル: '+', '.join(att),'']
        elif last!='assistant': L+=["",f"## 🤖 Claude（{hd}）",""]; last='assistant'
        if texts: L+=['',red('\n\n'.join(texts)),'']; na+=(k=='assistant')
        L+=[red(t) for t in tools]
    if nu==0 and na==0: continue
    name=f"{label}_{re.sub(r'[^0-9A-Za-z぀-ヿ一-鿿]+','_',titles[sid]).strip('_')[:50]}_{sid[-6:]}.md"
    open(os.path.join(out,name),'w',encoding='utf-8').write(re.sub(r'\n{3,}','\n\n','\n'.join(L))+'\n')
    print(json.dumps({'file':name,'user_msgs':nu,'claude_msgs':na},ensure_ascii=False))
