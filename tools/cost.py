"""What did subagents save against doing the same work in the main chat? Reads the transcripts, changes nothing.
usage: python3 cost.py [from YYYY-MM-DD] [to YYYY-MM-DD]    (default: the last 7 days; days start at midnight UTC)
Weights are list prices, because the plan's own formula is not published. An estimate at the high end: it assumes the
main chat would have made the same calls and that nothing would have been delegated without Conductor. It says nothing
about how good the subagents' work was. The size at which a main chat compacts is taken from your largest main chat.
Workflow agents are listed apart, since Conductor does not start them. A new model needs a line in PRICE."""
import bisect,collections as C,datetime as D,glob,json,os,sys
from multiprocessing import Pool
ROOT=os.path.join(os.environ.get('CLAUDE_CONFIG_DIR') or os.path.expanduser('~/.claude'),'projects')
# $ per million: input, 5-minute write, 1-hour write, cache read, output (platform.claude.com pricing, 2026-12-30)
PRICE={'opus-5-6':(4,5,8,.2,20),'opus-5-5':(4,5,8,.2,20),'opus-5':(5,6.25,10,.5,25),'sonnet-5':(2,2.5,4,.1,10),'fable-5-2':(8,10,16,.2,40),'fable-5':(10,12.5,20,.25,50)}
def price(m,ctx):
    if 'haiku-5-5' in m: return (.1,.125,.2,.01,.5) if ctx<=1e5 else (.5,.625,1,.05,2.5)
    return next((p for k,p in PRICE.items() if k in m),None)
ctx=lambda r:sum(r[2:6])
def cost(r):
    p=price(r[1],ctx(r)); return sum(a*b for a,b in zip(r[2:7],p))/1e6 if p else 0
def read(f):
    p=os.path.relpath(f,ROOT).split('/'); sub='subagents' in p; recs={}; on=False
    for l in open(f,errors='ignore'):
        on=on or 'agent-router conductor mode is on' in l or '# Conductor mode (agent-router is on)' in l
        if '"usage"' not in l: continue
        try: d=json.loads(l)
        except ValueError: continue
        m=d.get('message') or {}; u=m.get('usage') if d.get('type')=='assistant' else None
        if not u or m.get('model')=='<synthetic>': continue
        n=lambda k:u.get(k) or 0; h=(u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0
        r=(d.get('timestamp') or '',m.get('model') or '',n('input_tokens'),n('cache_creation_input_tokens')-h,h,n('cache_read_input_tokens'),n('output_tokens'))
        old=recs.get(m.get('id'))
        if old is None or r[6]>old[6]: recs[m.get('id')]=((old or r)[0],)+r[1:]
    return {'chat':p[1] if sub else p[-1][:-6],'kind':'workflow' if 'workflows' in p else 'agent' if sub else 'main','recs':recs,'on':on}
if __name__=='__main__':
    if set(sys.argv[1:])&{'-h','--help'}: sys.exit(__doc__)
    now=D.datetime.now(D.timezone.utc); a=sys.argv[1] if len(sys.argv)>1 else (now-D.timedelta(days=7)).strftime('%Y-%m-%d'); b=sys.argv[2] if len(sys.argv)>2 else '9999'
    fs=[f for f in glob.glob(ROOT+'/**/*.jsonl',recursive=True) if os.path.getmtime(f)>=D.datetime.fromisoformat(a+'T00:00+00:00').timestamp()]
    with Pool(min(6,os.cpu_count() or 1)) as p: files=list(p.imap_unordered(read,fs,chunksize=4))
    seen=set() # a resumed chat repeats its old messages in a new file
    for o in sorted(files,key=lambda o:(min((r[0] for r in o['recs'].values()),default='~'),len(o['recs']),o['chat'])):
        o['r']=sorted(r for k,r in o['recs'].items() if k not in seen); seen|=set(o['recs'])
    inside=lambda r:a<=r[0]<b
    total=C.Counter(); unknown={r[1] for o in files for r in o['r'] if inside(r) and not price(r[1],0)}
    for o in files: total[o['kind']]+=sum(cost(r) for r in o['r'] if inside(r))
    main={o['chat']:o for o in files if o['kind']=='main' and o['r'] and o['on']}; res=C.defaultdict(C.Counter); used=C.Counter()
    if not main: sys.exit(f'No chats with Conductor on since {a}. Use the mod for a few days, then run this again.')
    LIMIT=max(ctx(r) for o in files if o['kind']=='main' for r in o['r'])
    for o in files:
        if o['kind']!='agent' or not o['r'] or o['chat'] not in main or not inside(o['r'][0]): continue
        mr=main[o['chat']]['r']; i=max(0,bisect.bisect_right([r[0] for r in mr],o['r'][0][0])-1); m=mr[i]; p=price(m[1],0)
        if not p: continue
        w=p[2] if m[4]>=m[3] else p[1]; grown=0; last=ctx(o['r'][0]); there=0
        for k,r in enumerate(o['r']):
            new=max(0,ctx(r)-last) if k else 0; last=ctx(r)
            there+=(min(LIMIT,ctx(m)+grown)*p[3]+new*w+r[6]*p[4])/1e6; grown+=new
        for j in range(i+1,len(mr)): # what the work would have left in the chat, until it compacts
            r=mr[j]; at=(o['chat'],j)
            if ctx(r)<.6*ctx(m): break
            add=min(grown,max(0,LIMIT-ctx(r)-used[at])); used[at]+=add; there+=add*p[3]/1e6; m=r
        kind=next((x for x in('haiku','sonnet','opus','fable') if x in o['r'][0][1]),'other'); res[kind].update(n=1,here=sum(map(cost,o['r'])),there=there)
    print(f"{a} to {b if b!='9999' else 'now'}, at list prices: "+', '.join(f'{k} ${v:.0f}' for k,v in total.most_common())+(f"\nNOT PRICED: {unknown}" if unknown else ''))
    for k,c in sorted(res.items()): print(f"{k:7}{c['n']:5} agents  cost ${c['here']:.0f}, in the main chat ${c['there']:.0f}")
    here=sum(c['here'] for c in res.values()); there=sum(c['there'] for c in res.values()); n=sum(c['n'] for c in res.values()); hand=.075*n; all_=sum(total.values()); saved=there-here-hand
    print(f"saved about ${saved:.0f} after handing over (about 7 cents each), {100*saved/max(1,all_+saved):.0f}% of all use")
