// Untrusted note content is built exclusively with text nodes and known DOM elements.
export function resolvePath(target, source, manifest, image = false) {
  let raw = String(target).split('|')[0].split('#')[0].trim()
  try { raw = decodeURIComponent(raw) } catch { return null }
  if (!raw || /[:\\\x00-\x1f]/.test(raw) || raw.startsWith('/')) return null
  const paths = manifest.filter(entry => entry.hash !== null).map(entry => entry.path)
  function normalize(path) {
    const parts=[]
    for (const part of path.split('/')) {
      if (part==='..') { if (!parts.length) return null; parts.pop() }
      else if (part && part!=='.') { if (part.startsWith('.')) return null; parts.push(part) }
    }
    return parts.join('/')
  }
  const dir=source.includes('/') ? source.slice(0,source.lastIndexOf('/')+1) : ''
  const candidates=[normalize(raw),normalize(dir+raw)]
  if (!image && !/\.md$/i.test(raw)) candidates.push(...candidates.map(path=>path && `${path}.md`))
  const exact=candidates.find(path=>path && paths.includes(path))
  if (exact) return exact
  const filename=raw.split('/').at(-1)
  const matches=paths.filter(path=>path.split('/').at(-1)===filename || (!image && path.split('/').at(-1)===`${filename}.md`))
  return matches.length===1 ? matches[0] : null
}
export function externalLink(value) {
  try { const url=new URL(value);return ['https:','http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null }
  catch { return null }
}
export function imageUrl(path, rev, vault) { const query=new URLSearchParams({path});if (rev) query.set('rev',String(rev));if(vault)query.set('vault',vault);return `/web/api/image?${query}` }
function element(tag,text) { const node=document.createElement(tag);if (text!==undefined) node.textContent=text;return node }

export function renderMarkdown(content, { path, manifest, onOpen, vault }) {
  const fragment=document.createDocumentFragment()
  function inline(parent,text) {
    const pattern=/!\[\[([^\]]+)\]\]|\[\[([^\]]+)\]\]|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g
    let last=0
    for (const match of text.matchAll(pattern)) {
      parent.append(document.createTextNode(text.slice(last,match.index)));last=match.index+match[0].length
      const imageTarget=match[1] ?? match[4], linkTarget=match[2] ?? match[6]
      if (imageTarget!==undefined) {
        const resolved=resolvePath(imageTarget,path,manifest,true)
        if (resolved && /\.(png|jpe?g|gif|webp|avif)$/i.test(resolved)) {
          const img=element('img');img.alt=match[3] || resolved.split('/').at(-1);img.loading='lazy';img.decoding='async';img.src=imageUrl(resolved,manifest.find(entry=>entry.path===resolved)?.rev,vault)
          img.addEventListener('error',()=>{ const label=element('span',`图片暂时无法显示：${img.alt}`);label.className='image-caption';img.replaceWith(label) },{once:true});parent.append(img)
        } else { const label=element('span',`[图片：${match[3] || imageTarget}]`);label.className='image-caption';parent.append(label) }
      } else if (linkTarget!==undefined) {
        const label=match[5] || match[2].split('|')[1] || match[2].split('|')[0]
        const resolved=resolvePath(linkTarget,path,manifest)
        const external=externalLink(linkTarget)
        if (resolved) { const button=element('button',label);button.type='button';button.className='inline-link';button.addEventListener('click',()=>onOpen(resolved));parent.append(button) }
        else if (external) { const a=element('a',label);a.href=external;a.target='_blank';a.rel='noopener noreferrer';parent.append(a) }
        else parent.append(document.createTextNode(label))
      } else parent.append(element(match[7]!==undefined?'code':'strong',match[7]??match[8]))
    }
    parent.append(document.createTextNode(text.slice(last)))
  }
  const lines=content.replace(/\r\n?/g,'\n').split('\n')
  let code=null, list=null, paragraph=[]
  function flush() { if (paragraph.length) { const p=element('p');inline(p,paragraph.join('\n'));fragment.append(p);paragraph=[] } }
  for (let index=0;index<lines.length;index++) {
    const line=lines[index]
    if (/^\s*```/.test(line)) {
      flush();list=null
      if (code===null) code=[]
      else { const pre=element('pre');pre.append(element('code',code.join('\n')));fragment.append(pre);code=null }
      continue
    }
    if (code!==null) { code.push(line);continue }
    if (line.trim()==='') { flush();list=null;continue }
    const heading=/^(#{1,6})\s+(.+)$/.exec(line), item=/^\s*(?:([-*+])|\d+[.)])\s+(.+)$/.exec(line)
    if (heading) { flush();list=null;const h=element(`h${heading[1].length}`);inline(h,heading[2]);fragment.append(h) }
    else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flush();list=null;fragment.append(element('hr')) }
    else if (/^>\s?/.test(line)) { flush();list=null;const quote=element('blockquote');inline(quote,line.replace(/^>\s?/,''));fragment.append(quote) }
    else if (item) {
      flush();const tag=item[1]?'ul':'ol'
      if (!list || list.tagName.toLowerCase()!==tag) { list=element(tag);fragment.append(list) }
      const li=element('li'), checkbox=/^\[([ xX])\]\s*(.*)$/.exec(item[2])
      if (checkbox) { const box=element('input');box.type='checkbox';box.disabled=true;box.checked=checkbox[1]!==' ';box.setAttribute('aria-label',box.checked?'已完成':'未完成');li.append(box,document.createTextNode(' '));inline(li,checkbox[2]) }
      else inline(li,item[2]);list.append(li)
    } else { list=null;paragraph.push(line) }
  }
  flush();if (code!==null) { const pre=element('pre');pre.append(element('code',code.join('\n')));fragment.append(pre) }
  return fragment
}
