#!/usr/bin/env python3
"""Writes packages/game/src/entities/monsters/flash.ts from id's rerelease headers (game.h's
monster_muzzleflash_id_t and m_flash.h's monster_flash_offset), working each constant expression out
as the compiler does. Run from the repo root after scripts/fetch-id-source.sh rerelease:

    python3 scripts/gen-monster-flash.py [.id-source/rerelease] [out.ts]
"""
import os,re,struct,sys
F=lambda x: struct.unpack('f',struct.pack('f',x))[0]
def ev(s, preserve_types=False):
    toks=re.findall(r'\d+\.\d*[fF]?|\d*\.\d+[fF]?|\d+[fF]?|[-+*/()]',s)
    assert ''.join(toks)==re.sub(r'\s','',s),(s,toks)
    pos=[0]
    def peek(): return toks[pos[0]] if pos[0]<len(toks) else None
    def nxt():
        t=toks[pos[0]]; pos[0]+=1; return t
    def coerce(v, is_float):
        return F(v) if is_float else float(v)
    def combine(op, a, b):
        va, fa = a
        vb, fb = b
        is_float = (not preserve_types) or (fa and fb)
        if not is_float:
            va, vb = float(va), float(vb)
        if op == '+': res = va + vb
        elif op == '-': res = va - vb
        elif op == '*': res = va * vb
        else: res = va / vb
        return (coerce(res, is_float), is_float)
    def atom():
        t=nxt()
        if t=='-':
            v, is_float = atom()
            return (coerce(-v, is_float), is_float)
        if t=='(':
            v=expr(); assert nxt()==')'; return v
        if preserve_types:
            is_float = t.endswith(('f', 'F'))
            return (coerce(float(t.rstrip('fF')), is_float), is_float)
        return (F(float(t.rstrip('fF'))), True)
    def term():
        v=atom()
        while peek() in ('*','/'):
            o=nxt(); b=atom(); v=combine(o, v, b)
        return v
    def expr():
        v=term()
        while peek() in ('+','-'):
            o=nxt(); b=term(); v=combine(o, v, b)
        return v
    val, _=expr(); assert pos[0]==len(toks); return F(val)
rr=sys.argv[1] if len(sys.argv)>1 else '.id-source/rerelease'
out_path=sys.argv[2] if len(sys.argv)>2 else 'packages/game/src/entities/monsters/flash.ts'
classic=os.path.exists(os.path.join(rr,'game','m_flash.c'))
if classic:
    g=open(os.path.join(rr,'game','q_shared.h')).read()
    names=[(n,int(v,0)) for n,v in re.findall(r'^\s*#define\s+(MZ2_\w+)\s+(0x[0-9a-fA-F]+|\d+)\s*$',g,re.M)]
else:
    g=open(os.path.join(rr,'game.h')).read()
    body=g[g.index('enum monster_muzzleflash_id_t'):]
    body=body[body.index('{')+1:body.index('MZ2_LAST')]
    body=re.sub(r'//.*','',body)
    names=[]
    for tok in body.split(','):
        tok=tok.strip()
        if not tok: continue
        m=re.match(r'(MZ2_\w+)(\s*=\s*(\w+))?$',tok); assert m, tok
        if m.group(3):
            v=m.group(3); val=int(v,0) if v[0].isdigit() else dict(names)[v]
        else: val=names[-1][1]+1 if names else 0
        names.append((m.group(1),val))
last=names[-1][1]+1
flash_src=os.path.join(rr,'game','m_flash.c') if classic else os.path.join(rr,'m_flash.h')
f=open(flash_src).read()
f=f[f.index('{',f.index('monster_flash_offset'))+1:]
f=re.sub(r'//.*','',f); f=f[:f.index('};')]
if classic:
    values=[ev(x, preserve_types=True) for x in f.rstrip().rstrip(',').split(',') if x.strip()]
    assert len(values)%3==0,len(values)
    rows=[values[i:i+3] for i in range(0,len(values),3)]
else:
    vecs=re.findall(r'\{([^{}]*)\}',f)
    rows=[[ev(x) for x in v.split(',')] for v in vecs]
assert all(len(r)==3 for r in rows)
assert len(rows)==last+1,(len(rows),last)
def js(x):
    r=repr(x)
    return r[:-2] if r.endswith('.0') else r
out=['/**',
" * Monster muzzle flashes and their origins, generated from id's headers.",
' * Classic expressions preserve C literal types (double until stored in float); rerelease expressions',
' * are evaluated in float32. Regenerate with scripts/gen-monster-flash.py. Run with .id-source/full to',
' * produce the v3.21 classic table or .id-source/rerelease for the rerelease table.',
' */',
'',
'/** monster_muzzleflash_id_t */',
'export const MZ2 = {']
for n,v in names: out.append(f'  {n[4:]}: {v},')
out+=['  LAST: %d,' % last, '} as const;','',
'/** monster_flash_offset, by MZ2 id. */',
'export const monster_flash_offset: readonly { readonly x: number; readonly y: number; readonly z: number }[] = [']
for x,y,z in rows: out.append(f'  {{ x: {js(x)}, y: {js(y)}, z: {js(z)} }},')
out.append('];')
open(out_path,'w').write('\n'.join(out)+'\n')
