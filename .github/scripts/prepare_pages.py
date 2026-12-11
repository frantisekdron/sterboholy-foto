"""Build the client gallery. Keep previews on Pages and full-size encrypted originals in GitHub."""
from pathlib import Path
import json,shutil,sys,re
src=Path(sys.argv[1]).resolve();dst=Path(sys.argv[2]).resolve();sha=sys.argv[3]
assert re.fullmatch('[0-9a-f]{40}',sha)
dst.mkdir(parents=True,exist_ok=True);med=dst/'media';med.mkdir(exist_ok=True)
m=json.loads((src/'revize.json').read_bytes());local=set()
for e in m['photos']:
 local.update([e['thumbnail'],e['before']])
 for v in e['versions']:
  local.add(v['image'])
  if v.get('compareBefore'):local.add(v['compareBefore'])
# The lightbox, Sreality ZIP, and the most recent annotated garden original work fully on Pages.
local.update(x['file'] for x in m['packs']['sr']['items'])
local.update(e['versions'][-1]['download'] for e in m['photos'] if e.get('graphic'))
for f in local:
 assert re.fullmatch(r'[A-Za-z0-9_-]+\.bin',f)
 shutil.copyfile(src/'media'/f,med/f)
for f in ['.nojekyll','index.html','revize.json','config.js','config.json','robots.txt','galerie.css']:shutil.copyfile(src/f,dst/f)
s=(src/'galerie.js').read_text(); needle="fetch('media/' + encodeURIComponent(file))";assert s.count(needle)==1
raw='https://raw.githubusercontent.com/frantisekdron/sterboholy-foto/'+sha+'/media/'
s='const pagesMedia = new Set('+json.dumps(sorted(local),separators=(',',':'))+');\n'+s.replace(needle,"fetch((pagesMedia.has(file) ? 'media/' : "+json.dumps(raw)+") + encodeURIComponent(file), {credentials:'omit',referrerPolicy:'no-referrer'})")
(dst/'galerie.js').write_text(s)
html=(dst/'index.html').read_text();html,n=re.subn(r'galerie\.js\?v=[^"]+',f'galerie.js?v={sha[:16]}',html);assert n==1;(dst/'index.html').write_text(html)
print(len(local),'encrypted gallery files staged')
