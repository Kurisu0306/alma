// Shared by the authenticated reader and the Web client. File paths must
// come from assistant links, completed file edits or a matching Alma send.
function outputLinks() {
  const image = /\.(?:png|jpe?g|gif|webp)$/i
  const text = /\.(?:md|markdown|txt|log|csv|tsv|json|jsonl|yaml|yml)$/i
  function resolve(raw,fromSend=false) {
    if (!/^(?:sandbox:|file:\/\/)?\/(?!\/)/i.test(raw)) return
    let file
    try { file = decodeURIComponent(raw.replace(/^(?:sandbox:|file:\/\/)/i,'').split(/[?#]/)[0]) }
    catch { return }
    if (file.length>1024 || /[\\\x00-\x1f\x7f]/.test(file) ||
        file.slice(1).split('/').some(x=>!x || x.startsWith('.'))) return
    const name = file.slice(file.lastIndexOf('/')+1)
    if (name.length>250 || !/\.[a-z0-9]+$/i.test(name)) return
    const picture = image.test(name), readable = text.test(name)
    if (!picture && !readable && !/\.(?:pdf|xlsx?|pptx?|docx?|zip|html?|mp4|webm|wav|mp3|parquet)$/i.test(name)) return
    if (!(fromSend && /^\/tmp\/[^/]+$/.test(file)) && !/^\/mnt\/data\/[^/]+$/.test(file) &&
        !/^\/(?!tmp\/|mnt\/data\/|dev\/|proc\/|sys\/)(?:.+\/)?README\.md$/i.test(file) &&
        !/^\/(?!tmp\/|mnt\/data\/|dev\/|proc\/|sys\/)(?:.+\/)?(?:outputs|reports|artifacts)\//.test(file)) return
    return {file,name,picture,readable,html:/\.html?$/i.test(name),ext:name.split('.').pop().toUpperCase()}
  }
  function replace(source,fn,lookup=resolve) {
    if (typeof source!=='string') return source
    let fence
    return source.split('\n').map(line=>{
      const marker = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1]
      if (marker) {
        if (!fence) fence=marker
        else if (marker.startsWith(fence)) fence=null
        return line
      }
      if (fence || !line.includes('](')) return line
      return line.replace(/(!?)\[([^\]\n]{0,512})\]\((<[^>\n]{1,2048}>|[^<>\n)]{1,2048})\)/g,
        (all,bang,label,path)=>{
          const entry=lookup(path.replace(/^<|>$/g,''))
          return entry ? fn(entry,label,!!bang,all) : all
        })
    }).join('\n')
  }
  function sent(t) {
    if (!t?.done || t.error || t.is_error || t.exit_code ||
        !/^(bash|shell|exec_command|run_command)$/i.test(t.name)) return []
    const cmd=t.input?.command || t.input?.cmd
    if (typeof cmd!=='string' || typeof t.result!=='string') return []
    const rows=[]
    for (const m of t.result.matchAll(/^✅ Sent (\/[^\r\n]+) to the user: (their Alma chat draws it as a live widget|it shows in their Alma chat as a file they can open)\.\r?$/gm)) {
      const widget=m[2].endsWith('live widget')
      const match=cmd.split('\n').some(line=>{
        const prefix=/^\s*(?:\/(?:root|home\/[\w.-]+)\/\.local\/bin\/|~\/\.local\/bin\/)?alma\s+send\s+(file|photo|audio|video|widget)\s+/.exec(line)
        if (!prefix || (prefix[1]==='widget')!==widget || /--(?:thread|chat)\b/.test(line)) return false
        const rest=line.slice(prefix[0].length)
        return ['"',"'",""].some(q=>rest.startsWith(q+m[1]+q) && /^($|\s)/.test(rest.slice(m[1].length+2*q.length)))
      })
      if (!match) continue
      const entry=resolve(encodeURI(m[1]),true)
      if (entry && entry.file===m[1] && (!widget || entry.html)) rows.push({...entry,widget})
    }
    return rows
  }
  function written(t) {
    if (t?.done && !t.error && !t.is_error && !t.exit_code && /^(?:write|edit|multiedit|write_file|edit_file)$/i.test(t.name)) {
      const file=t.input?.file_path || t.input?.path
      if (typeof file==='string' && file.startsWith('/') && !file.startsWith('/mnt/data/')) return resolve(encodeURI(file))
    }
  }
  function references(items) {
    const files=new Map()
    for (const item of items || []) {
      if (item?.kind==='tool') {
        const file=written(item.tool)
        if (file) files.set(file.file,file)
        for (const entry of sent(item.tool)) files.set(entry.file,entry)
      }
      if (item?.kind==='assistant') replace(item.text,(entry,label,img,all)=>{
        if (!files.has(entry.file)) files.set(entry.file,entry)
        return all
      })
    }
    return files
  }
  // Recognize only links issued by this Web deployment. Rebuild requests
  // from validated fields and check the original pane's own transcript.
  function shared(raw,base) {
    if (!/^https?:\/\//i.test(raw)) return
    try {
      const u=new URL(raw), q=u.searchParams
      if (u.origin!==base.origin || u.pathname!==base.pathname || u.hash ||
          u.username || u.password || !/^hc:t[0-9a-z]+$/.test(q.get('pane'))) return
      for (const key of q.keys()) {
        if (!['pane','path','before','preview'].includes(key) || q.getAll(key).length!==1) return
      }
      if (q.has('before') && !/^\d{1,16}$/.test(q.get('before')) ||
          q.has('preview') && q.get('preview')!=='1') return
      const file=q.get('path'), entry=resolve(encodeURI(file),true)
      if (entry && entry.file===file) return {...entry,source:q.get('pane'),cursor:q.get('before')}
    } catch { /* A malformed URL stays an ordinary link. */ }
  }
  return {replace,resolve,sent,written,references,shared}
}
module.exports = outputLinks
